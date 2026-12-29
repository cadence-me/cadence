---
name: Cadence Tracker
description: A sparse, square, IBM Plex Sans-forward visual system for a public behavior tracker and BehaviorLog reference surface.
colors:
  primary: "#3572b3"
  background: "#FDFCFB"
  surface: "#F4F5F6"
  text: "#0A0B0C"
  muted-readable: "#626C75"
  accent: "#C84A31"
  alert-signal: "#C84A31"
  timeline-row-hover: "#eef6ff"
  timeline-needs-decision-hover: "#e8f2ff"
  timeline-completed-hover: "#2f669f"
typography:
  display:
    fontFamily: "IBM Plex Sans"
    fontSize: "30px"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0px"
  headline:
    fontFamily: "IBM Plex Sans"
    fontSize: "24px"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "0px"
  title:
    fontFamily: "IBM Plex Sans"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "0px"
  body:
    fontFamily: "IBM Plex Sans"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0px"
  label:
    fontFamily: "IBM Plex Sans"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "1px"
rounded:
  none: "0px"
spacing:
  sm: "8px"
  md: "24px"
  lg: "64px"
  xl: "120px"
  page-gutter: "clamp(20px, 4.5vw, 72px)"
  wide-page-gutter: "clamp(24px, 5vw, 80px)"
components:
  button-primary:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0"
    textDecoration: "underline"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.muted-readable}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0"
    textDecoration: "underline"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.accent}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0"
    textDecoration: "underline"
  input-field:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "8px 12px"
  behavior-record:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text}"
    typography: "{typography.title}"
    rounded: "{rounded.none}"
    padding: "20px"
  timeline-row:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text}"
    typography: "{typography.title}"
    rounded: "{rounded.none}"
    padding: "24px"
  nav-active:
    backgroundColor: "{colors.timeline-row-hover}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "12px"
---

# Design System: Cadence Tracker

## 1. Overview

**Creative North Star: "The Quiet Ledger"**

The interface is a private field log and public reference surface: square, calm, legible, and exact. It uses IBM Plex Sans type, quiet rules, broad whitespace, black underlined primary actions, compact form controls, small heatmap cells, and flat product captures across the implemented auth shell, Behaviors screen, Timeline screen, Settings screen, and Astro marketing site.

This is product UI, not a poster. The look can be distinctive, but every screen must still work quickly for marking occurrences, reading Needs decision, editing behaviors, checking basic analytics, and exporting records.

**Key Characteristics:**

- IBM Plex Sans-only typography.
- Bleached off-white background with quiet ash dividers.
- Muted blue used for selected recurrence presets, completed cells, and completed Timeline state.
- Pale timeline blue used for the current navigation route state.
- Rust red used for explicit Not Completed decisions and rare caution states.
- Square corners, no shadows, no blur, no rounded cards.
- Spacious desktop rhythm with compact, stackable mobile layouts.
- Shared page gutters should keep public pages from touching the viewport
  edge; wide marketing sections use the wider gutter token before max-width
  clamping.
- Behaviors and Settings may use the shared decorative page banner
  full width above route content.
- Public marketing pages keep the same square ledger vocabulary while making
  Cadence the first narrative position and treating BehaviorLog as the open
  portability layer behind Cadence exports.

## Ticket 132 review bench

Each timed event gets one marker at its start, or on the first visible day if it
started earlier. Later days retain duration segments without repeated markers.
Drawers fit their content with 16px padding and reserve only their rendered height.

All-day controls are absent when the day has no all-day events. Otherwise they
show “All day: {first event title}”, with “+N more” for additional visible events.
Dismissed events retain a Restore control. Hover, focus, click, and tap open the
same persistent preview. The preview has no repeated heading or divider. Each
event owns a View details button that opens only that event in the centered details
modal. Closing details returns focus to the original timeline control.


`app/design-system/DayProgressBench.tsx` compares current grouped rows with
proposed chronological rows using the actual OccurrenceRow component. It is
development-only synthetic evidence, excluded from product usage and interaction
counts. The revised candidate keeps timed Calendar context left of one continuous axis
and the ledger exclusively right. Restore action padding is 12px on narrow layouts and 16px on desktop. Day headers align
with the ledger while the axis continues through headers and days. Equal-time
peers keep visible actual-time labels without Behavior-facing ticks, nodes, or a
bracket. Desktop keeps Completed and Not Completed text visible by default and
hides it only when the measured title and actions do not fit. Mobile uses
icon-only actions with screen-reader labels, tooltips, and 44px targets. The
current grouped reference stays unchanged. There is no right-side All day
column. All Day Events sits beside the ledger-header day title and wraps on narrow
layouts. It uses
the same fixed bottom non-modal hover/focus preview drawer as timed Calendar events. The drawer reserves
matching viewport space, is at most `min(18rem, 40dvh)` (a maximum, never a fixed height), and scrolls internally. It persists until explicit
dismissal or replacement so a pointer can reach it. Each event’s View details action opens its own centered native details modal.
Close or Escape returns focus without reopening the preview. Dismiss and restore change local presentation
only. Use centered perpendicular stems without axis nodes for Calendar events;
group only identical original start instants in one event lane. Nearby starts remain separate. Timed-event hover/focus previews show actual
duration as a solid 1px magenta axis segment from the displayed original-day perpendicular-stem contact. It preserves mapped
length to the day body bottom. An overnight continuation starts at the next section top above its heading, continues to the event end without another marker or stem; details retain actual times. No
permanent duration bars appear, with one exception: owner decision D2, "Next trip only"
(`docs/DECISIONS.md`, 2026-11-04; Ticket 270), keeps the next trip's marks visible without
hover, in the form owner decision D13 chose (see "Next trip marker (Ticket 270)"). The current-time dot uses brand blue without a
row tint. No persistent overlap fill or edge appears. Hover/focus changes only overlapping Behavior borders to the owner-selected Poline facet `#DA3278`. Point
overlap uses `start <= activation < end`; estimated-duration overlap is half-open.
Completed and Not Completed fills remain unchanged. Preserve all other layout, colors, and
typography. `docs/qa/day-progress-layout.md` records
geometry and acceptance limits. The owner accepted the seventh-revision baseline
on 2026-09-16. Minor polish is deferred; production stacking stays unchanged
until Ticket 133 integration.

## 1.1 Surface Model

Cadence has one canonical design system with surface-scoped implementations.
The canonical system owns foundations, state semantics, accessibility
expectations, product language, and reusable component-family contracts. Each
surface may implement those contracts in its native runtime:

- **Authenticated web app:** Next.js/React live product components tracked by
  `design-system.manifest.json`, `design-system.usage.json`, and the local
  `/design-system` bench.
- **Astro marketing site:** static Astro templates and CSS that share Cadence
  tokens, section rhythm, marks, CTAs, and product-capture vocabulary without
  importing authenticated React components.
- **Desktop:** Tauri consumes shared foundations and product UI across all four
  screens. Native parity remains under verification; the operator bench is separate.
- **Mobile:** future local-first surface; implementation remains deferred.

`design-system.surfaces.json` is the machine-readable cross-surface catalog.
It groups tokens, primitives, navigation, layouts, patterns, and product
modules into canonical families, then maps each family to web, marketing,
desktop, and mobile implementations or planned notes. A surface may use a
different language or framework as long as it satisfies the shared contract.

Shared code should start at tokens and framework-light primitives. Do not
extract full product modules into `packages/ui` until another scheduled runtime
needs them and the extraction removes real duplication.

Ticket 109 moves canonical CSS variables to `packages/ui/tokens.css`, exported
as `@cadence/ui/tokens.css`. The web and marketing styles import that file.
The web retains its Tailwind directives and product classes; marketing keeps
its existing accent value, typography, layout tokens, and surface exceptions.
Token values and existing font loaders remain unchanged by extraction.

`@cadence/ui/fonts.css` supplies optional offline IBM Plex Sans through the
existing Fontsource 5.2.8 package. Its OFL notice ships as
`packages/ui/LICENSE.fonts.txt`. Desktop bundles and renders the font in actual
WKWebView. The web font loader remains unchanged. This package contains no visual
components, shells, or copied brand/audio assets. On 2026-08-31 the owner
authorized the six exact asset hashes for distribution inside Cadence; see
`docs/qa/2026-08-30-desktop-asset-provenance.md`. Third-party notices, MIT
exclusions, and reserved marks remain unchanged. Ticket 113's ad hoc preview is
in progress; original final-release acceptance remains deferred.

`@cadence/ui/runtime` supplies required refresh and link providers.
`WebRuntimeProvider` connects the web app and its bench to Next navigation.
Desktop `TimelineScreen` supplies local callbacks and reuses `TimelineGroup`,
`OccurrenceRow`, and `NeedsDecisionDialog`. `BehaviorsScreen` reuses the web
form, list, and review controls with a local review-link adapter. Desktop
reminder controls preserve dormant email intent without offering delivery.
`DesktopApp` retains the rail and mobile drawer structure; all four product screens
are wired. Its available-screen contract keeps unavailable screens disabled. The product entry connects these components to local services.
Native interaction and visual verification remain in progress.

`DesktopScreenFrame` preserves the existing page banner and content spacing.
Desktop Settings reuses `TimezonePanel` and adds native permission and readback
coverage controls. Complete, limited, and unverified states use factual text;
readback failure suppresses verified coverage claims. The desktop setup guide
reuses the existing checklist model and local dismissal preference. Settings
can reopen the guide without changing tracking data or requesting permission.

`DataSettings` shares the export, import and restore disclosures across web
and Mac. The Mac supplies native saving and local actions. Notes and time tracking remain off by
default. File preparation, save cancellation, and errors use existing text
status patterns. Native save/cancel, privacy choices, merge/replay, and restore
workflows passed on the original 0.2 build. The 0.3 build also verifies native
archive saving, privacy defaults, explicit Note/time inclusion, and import
validation with loss warnings. Representative native keyboard
navigation, Escape dismissal, and launcher focus also passed. The interaction
registry and native QA records retain remaining lifecycle/release gates.
Current 0.3 integration evidence lives in
`docs/qa/2026-08-30-desktop-0.3-acceptance.md`.

## 2. Colors

The palette is almost monochrome: black ink, bleached paper, subtle gray, and one muted blue. Red is a rare warning signal.

### Primary

- **Monolith Blue**: `#3572b3`, used for selected states, hover fills on selected controls, completed Timeline rows, and completed heatmap cells.
- **Timeline Row Hover**: `#eef6ff`, used for unresolved and Not Completed Timeline occurrence row hover and the current navigation route state.
- **Needs Decision Hover**: `#e8f2ff`, used for prior unresolved Needs decision occurrence row hover.
- **Completed Row Hover**: `#2f669f`, used for Completed Timeline occurrence row hover.

### Secondary

- **Rust Signal**: Used for explicit Not Completed decisions and rare destructive or caution states. Keep the language factual so the color marks a recorded state, not a moral failure.

### Neutral

- **Bleached Newsprint**: Main app background.
- **Cold Surface**: Secondary panels, empty states, skeleton loaders, inline note areas, inactive heatmap cells, and inactive navigation hover.
- **Ink Black**: Main text, icons, and hard text hierarchy.
- **Ash Line**: The single border color for dividers, controls, panels, rows, inputs, and heatmap cells.
- **Readable Ash**: Essential secondary text where the lighter muted gray would not meet contrast.

### Named Rules

**The Four-Color Rule.** Most screens should read as black, background, blue, and surface gray. Rust appears for explicit Not Completed decisions and genuine caution.

**The Contrast Rule.** Use Ash Line for all borders and quiet separators. Use Readable Ash or Ink Black for text that the user must read.

### Surface-Scoped Semantic Tokens

`packages/ui/tokens.css` separates **theme-level base tokens** (`--theme-background`, `--theme-foreground`, `--theme-muted-readable`, `--theme-line`, `--theme-primary`, `--theme-primary-foreground`, `--theme-accent`, `--theme-accent-foreground`, `--theme-focus`) from **surface-scoped semantic tokens** (`--foreground`, `--muted-readable`, `--muted-foreground`, `--line`, `--alert-signal`, `--alert-foreground`, `--focus`).

- Any container with a colored fill declares `data-surface="primary"` (Monolith Blue) or `data-surface="accent"` (Rust Signal). Descendants written with standard semantic classes (`text-foreground`, `text-muted-readable`, `border-line`, `text-alert-signal`, `.product-action`) adapt automatically without component-specific color overrides.
- Any nested default-background island inside a colored container (such as a `bg-background` `<input>` or `<textarea>`) resets with `data-surface="default"`, which re-binds semantic tokens back to `--theme-*`.
- Because `[data-surface="default"]` references `--theme-*` rather than hardcoded light colors, a future dark/night mode only needs to override `--theme-*` on `:root` (for example `:root[data-theme="dark"]`).

## 3. Typography

**Display Font:** IBM Plex Sans
**Body Font:** IBM Plex Sans
**Label Font:** IBM Plex Sans

**Character:** The type should feel mechanical and logged, not nostalgic or cute. Use scale, spacing, color, borders, and layout to create hierarchy instead of introducing another font or heavier weights.

### Hierarchy

- **Display** (400, 30px, 1.2): Page titles and prominent dates on larger screens only.
- **Headline** (400, 24px, 1.25): Section titles such as Timeline, Behaviors and Settings.
- **Section** (400, 20px, 1.25): Major in-page panels and grouped content headings.
- **Title** (400, 18px, 1.25): Behavior titles, occurrence titles, card headings, and form section titles.
- **Body** (400, 14px, open leading): Notes, descriptions, recurrence summaries, and normal explanatory text. Keep prose to 65-75ch.
- **Label** (400, 12px, 1px tracking): Navigation labels, button labels, status pills, table labels, and compact metadata.

The active Tailwind text scale is shifted one step smaller than the framework default: `text-4xl` renders at 30px, `text-3xl` at 24px, `text-2xl` at 20px, `text-base` at 14px, and `text-sm` at 12px.
The active Tailwind font-weight scale is flattened for this no-bold experiment: `font-medium`, `font-semibold`, `font-bold`, and heavier utilities all render at 400.

### Named Rules

**The IBM Plex Sans Rule.** Do not introduce serif, display, script, or secondary sans fonts.

**The No-Cramped-Type Rule.** Letter spacing is never negative. The reference aesthetic comes from IBM Plex Sans letterforms and square layout, not squeezed letters.

**The Uppercase Limit Rule.** Headings, short labels, and buttons may use uppercase. Body copy, notes, descriptions, and helper text must use normal sentence case.

## 4. Elevation

This system is flat by default. Depth is created with borders, spacing, surface color, and full filled states, not shadows.

### Named Rules

**The No-Shadow Rule.** Do not use drop shadows, glass effects, blurred panels, or soft floating cards.

**The Quiet Divider Rule.** Prefer single 1px Ash Line dividers over full perimeter boxes. Inputs, select controls, compact chips, true dialogs, and dense data tables may still use enclosure when the boundary is functional. Hierarchy comes from fill, spacing, and typography rather than heavier border weight.

**The One-Line-Per-Boundary Rule.** Any boundary between two neighbors is drawn exactly once. Stacked page sections take a single divider between them (`divide-y` on the stack, or `border-t` on every section after the first), never per-section `border-y`, which doubles the line across the gap. A nested container never redraws its parent's boundary: a list inside a section uses inner `divide-y` only, with no outer border, and inline status text does not carry its own `border-t`.

Occurrence Note feedback uses the existing Timeline strong/error text roles,
with foreground/accent fallbacks outside a Timeline row. Both roles become
white on Completed and Not Completed fills. Feedback has no divider and aligns
with Save note on desktop. Expanded rows match bottom and horizontal insets:
12px on mobile and 16px from the small breakpoint.

**The Spacing Scale.** Vertical space encodes hierarchy on a fixed ladder, and parallel objects always share the same value:

| Boundary | Space | Owner |
|---|---|---|
| Page header rule → content; page-level siblings | 48px (`gap-12`) | the screen-frame stack |
| Section ↔ section | 16px + 1px rule + 16px (33px, rule centered) | the section stack: `divide-y` with `py-4` sections, `first:pt-0 last:pb-0` |
| Sub-block ↔ sub-block inside a section (fieldsets) | 24–32px | the section's own grid |
| Heading block → its content | 16px (`mt-4`) | the section |
| Sibling items (form controls, paragraphs) | 12px (`gap-3`) | the content grid |
| Tight groups (stat rows, dl pairs) | 8px (`gap-2`) | the group |
| Label → value | 4px (`gap-1`) | the item |

A boundary's space always exceeds every boundary one level below it; header rules echo in halves (page title→rule 24, rule→content 48). Title→description is 12px (`mt-3`) at every tier. Row density keeps three named tiers — 8px dense feed rows (Timeline), 12px ledger rows (settings links, setup rows), 16px airy rows (export downloads, behavior records) — chosen per surface, never mixed within one list. Overlay panels pad at 16px with 12px inner insets. Timeline is exempt at the top: its day headers are the page's first tier and keep their promoted 48px rhythm. Public account pages follow the same ladder one step airier (24px section padding, 33→49px section gaps).

**The Heading Ladder.** Page title `text-3xl sm:text-4xl` → super/promoted headers (Settings groups, Timeline's today date) `text-2xl` → section headings `text-xl` → row titles `text-lg` and below. Headings never carry bold overrides; weight stays normal per the type experiment.

## 5. Components

### Buttons

- **Primitive:** Text on a transparent background with a thin underline. This is the default action/link vocabulary in the design-system harness and for lightweight product actions.
- **Primary:** Ink Black text, underline, Label typography, and no perimeter box.
- **Secondary:** Readable Ash text, underline, Label typography, and no perimeter box.
- **Danger:** Rust Signal text, underline, Label typography, and no perimeter box. Use for factual destructive or caution actions such as Archive behavior.
- **Reserved fills:** Use filled button surfaces only for selected controls, destructive confirmations, fixed high-priority actions such as Needs decision, and cases where the target needs a larger touch surface.
- **Hover / Focus:** Hover may add non-reflowing text emphasis or shift secondary actions to Ink Black. Focus must use a visible 2px outline with offset.

### Alert notice

One look for "something is wrong", everywhere in the product: the model failed, data is out of date, the advisor's budget is reached, or a write was refused. `components/feedback/AlertNotice.tsx` (bench: `/design-system#ds-module-alert-notice`).

- **Structure:** a 16px warning-triangle icon (optional: a refused move inside a Timeline row leaves it out, at the owner's request of 2026-11-18), then a short label in Label typography, uppercase, in Rust Signal (`--alert-signal`), then the message in Body text in Ink Black (`--alert-foreground`), then at most one underlined text-link action. No box, fill, border, stripe or shadow, so it sits in a text-like surface such as the brief.
- **Labels:** model failed, "Advice unavailable"; data out of date, "Out of date" (or a specific one such as "Calendar not current"); budget reached, "Advisor paused"; write refused, "Not changed".
- **Message:** what happened, what still works, and when it returns or what to do ("Gym was just moved to 10:00 on another device."). No apology, no blame, no implementation terms.
- **Announcing:** a refused write answers the person's own action and uses `role="alert"`. Standing states use `role="status"`.
- **Never advice:** advice and advisor quips never use the warning icon, Rust Signal text or an alert label. An alert never carries a suggestion that could be read as the advisor's opinion; its one action only recovers.

### Notices

Every sentence about what just happened or the state something is in is a notice in the notices library: `packages/core/src/notices/catalog/*.json`, one file per feature, listed with its change record in `docs/NOTICES.md`. Screens show one with `<Notice id="…" />` (`components/feedback/Notice.tsx`), which draws it in its style; server code and plain strings use `noticeText("…")` from `@cadence/core/notices`. Change the words or style in the catalog, never at the call site, and add a `previous` record so the change can be reverted.

- **outcome:** what an action did. Ink italic; links in it (Undo) stay upright.
- **error:** something failed or was refused. One Rust Signal line through the Alert notice's inline variant, label first when it has one ("Not changed."), any recovery link in Ink below.
- **note:** a small aside, assumption or explainer. Readable Ash, the only grey; usually `text-xs`.
- **question:** asks the person to choose, with its answers as text links beside it. Ink, upright.

A raw `role="status"` or `role="alert"` outside `components/feedback/` is an older notice waiting to move into the library; `tests/notices.test.tsx` keeps their count from growing.

### Move for today

The person's own per-day move on the web Timeline (advisor plan, Phase 2C). Components: `components/timeline/OccurrenceMoveMenu.tsx`, `OccurrenceMoves.tsx`, `MoveConflictNotices.tsx` (bench: `/design-system#ds-module-occurrence-move`).

- **Menu:** "Move for today" is the last line of an expanded row, after Save note, as a secondary (Readable Ash) text button. Moves should come mostly from the advisor, so the person's own move is not promoted. It opens "Free today:" with up to three times as underlined text links, then "Other time" with a time field and a "Move" text link. No drag, no boxes, no filled buttons.
- **No confirmation:** a tap moves at once. Undo is the safety net: the move's notice in the bottom drawer (below) and the lasting "Moved from 9:00 AM · Undo" line on the row. Never a dark filled bar.
- **Confirmation (owner decision, 2026-11-18):** the shared Bottom drawer notice holds "Gym moved to 10:00 AM for today. Undo" (outcome text: Ink italic, Undo upright), the one-time first-move line and the reasons. It stays until closed or replaced by the next notice, so the reasons are not missed (owner decision, 2026-11-18).
- **Reasons:** right after a move, one muted line in the drawer offers "Why? Running late · Conflict · Low energy · Other". Ignoring it is fine; a tap reads back as "Reason noted".
- **Refusals** use the Alert notice's inline variant, as in the brief: one Rust Signal line at the row's size that starts with "Not changed.", then free times or "Move it again" in Ink below. Never advice. (Until 2026-11-20 the row used the stacked label; docs/NOTICES.md, Changes.)
- **Overlap after a schedule edit:** one plain line above the Timeline with "Yes · No · Other time" as text links. Nothing failed, so it is not an alert.

### Bottom drawer notice

The one place for short notifications (owner decision, 2026-11-18). `components/feedback/BottomDrawerNotice.tsx`; first use: the move confirmation.

- **Look:** the Calendar preview drawer: fixed to the bottom, full width, one Ash Line on top, Bleached Newsprint, no shadow or box, 16px padding, content capped at 72rem, a 44px Close icon action. Text and text-link actions only.
- **Ending:** each notification chooses. By default it stays until Close or until the next notification replaces it, as the move confirmation does. A timer is an option only when everything in it can also be done elsewhere. A timer pauses while the pointer or keyboard focus is inside and starts over when they leave.
- **Behavior:** non-modal; it never takes focus. Announced with `role="status"`, or `role="alert"` for something that needs action now. A new notification replaces the open one.
- **Not for errors** about a specific row or field: those stay next to what failed, in the Alert notice.

### Chat

The Chat page (advisor plan Phase 5B, `/chat`; `components/chat/ChatPage.tsx`, `ChatMessages.tsx`; bench: `/design-system?preview=chat&state=today`). Text-like throughout: no outlined buttons and no bordered bubbles, except the tool-line box below.

- **Layout:** the Timeline horse banner, the "Chat" title, then a quiet row of Readable Ash text links (New conversation · Past conversations). The conversation column is at most 48rem wide; replies keep a 65-75ch measure. The composer is sticky at the bottom with one Ash Line rule above it: a bordered text field that grows to six lines and a bold Send text link. On phones the composer spans the full width, respects the safe area, and the field scrolls into view when the keyboard opens.
- **Opening:** one Readable Ash `text-sm` line, "Chat can read all of your Cadence data, including notes and connected calendars. Change this in Settings." (the last sentence is a link), then three starter questions as Ink text links, one per line. The questions are picked in code from the person's own week (`chat-starters.resolver.ts`); three lines' height is held empty while they load, so nothing jumps, and a failed load shows the three general questions.
- **Messages:** the person's message sits right-aligned in a Cold Surface block (no border, square, max 85% wide). Cadence's reply is plain Ink Body text on the page.
- **Thinking:** whenever a reply is under way and no words are arriving (before the first tool line, and after tool lines until the text starts), the thinking horse (`components/chat/ChatThinkingHorse.tsx`; bench state `thinking`) sits at the left of the current tool line, or on a line of its own before the first action: a 44px horse silhouette with no eye, filled with Monolith Blue at 13% over the page colour and edged by a 34% hairline, galloping in place over a scrolling Ash Line curve with two blue dots and one accent dot. One inline SVG and CSS keyframes, 50 by 32px. It is decorative; screen readers hear "Reading your question…", then "Working on your answer…" once tool lines show. Reduced motion shows it still.
- **Streaming text:** the words of a reply that streams fade in over 420ms, 16ms apart within a batch (at most 900ms of stagger). A reopened conversation shows plain text. Reduced motion shows words at once.
- **Tool lines:** what chat looked at ("Looked at your Timeline", "Your calendar is off in Settings") is one Readable Ash `text-sm` line above the text it informs, followed by a small chevron. When several actions run in a row, the newest replaces the one before it with a short fade. The line is a text button: it opens a box under it that lists every action in order, and the chevron turns down. The box is the one bordered element in Chat (owner decision, November 25, 2026): 1px Ash Line, 12px radius, `text-sm` Readable Ash lines. While the reply is under way and no words are arriving, the thinking horse runs at the left of the line and the box aligns with the label.
- **Outcomes:** each write that ran is Outcome text: Ink italic with an upright Undo link when Undo is available.
- **Confirm:** the plain question, the pending changes as an indented list, then Yes · No as text links. After No: an italic "Not changed."; after expiry: an italic "This question expired. Nothing was changed."; after Yes the outcome lines follow the list.
- **Refusals and alerts:** the inline Alert notice, one Rust Signal sentence starting with its label ("Not changed. …", "Chat paused. …", "Chat unavailable. …", "Not answered. …"). A refused move lists up to three free times in Ink below ("Free: 5:30 PM · 9:00 PM"); choosing one sends it as a message. After a budget stop, outcomes already made stay above the alert.
- **Medical note:** "Cadence does not advise on medical matters." in Readable Ash `text-sm` under the reply.
- **Past conversations:** an uppercase Label heading, then titles with Today, Yesterday or a short date right-aligned in Readable Ash, separated by Ash Line dividers; Show older pages.
- **Side menu drawer:** the Chat menu row carries a small chevron at its right end (open on the first visit, then remembered per browser). Open, it lists up to five recent chat titles and "All conversations" under Chat, in `text-xs` Muted text, one line each, behind a single Ash Line rule that drops from the centre of the Chat icon, so they read as a sub-list and never compete with the main menu items. The open conversation is Ink. Collapsed (icon-only) desktop menus show no drawer.
- **Run states:** while a reply streams the bold Send link reads Stop (the same control, so focus stays put; Escape also stops). A stopped reply keeps what streamed and ends with "Stopped." in Readable Ash `text-sm`. A message the server never took returns to the field with its inline Alert sentence just above the field. A screen-reader-only status line announces Answering, Waiting for your Yes or No, Answered, Stopped and Not answered without moving focus.
- **Scrolling:** the page follows a streaming reply only while the newest line is on screen. After the person scrolls up, a Readable Ash "Jump to latest" text link appears right-aligned above the field. No smooth-scroll animation, so reduced motion needs no special case.

### Chips

- **Style:** Square, compact labels with 1px border.
- **State:** Selected chips use Monolith Blue fill with Bleached Newsprint text. Unselected chips stay background with Ink Black text.

### Cards / Containers

- **Corner Style:** Square corners (0px).
- **Background:** Bleached Newsprint for normal rows; Cold Surface for empty states, expanded details, and low-emphasis panels.
- **Shadow Strategy:** No shadows.
- **Border:** Prefer single Ash Line dividers and unboxed sections. Behavior records and Timeline occurrence rows are unboxed list rows. Use perimeter borders only where a real field, modal, table, or dense control needs an explicit boundary.
- **Internal Padding:** 16px for behavior rows (airy row tier), vertical 10-12px padding plus a compact horizontal inset for Timeline occurrence rows on both desktop and mobile. Page sections follow the Spacing Scale (16px section padding inside a divided stack) instead of large per-section padding.

### Inputs / Fields

- **Style:** Bleached Newsprint background, 1px Ash Line border, square corners, IBM Plex Sans body text, and 8px 12px padding.
- **Selects:** Native select controls use the shared select primitive: the same square field enclosure with the browser widget chrome removed (`appearance: none`) and a 16px Ink Black stroke chevron. The chevron sits at the field's standard 12px inset from the right border, mirroring the 12px left text inset, with right padding reserving 40px so text never runs under it.
- **Focus:** Keep the square geometry and add a visible outline.
- **Error / Disabled:** Errors use Rust Signal text. Disabled states use Cold Surface and Readable Ash.

### Behavior Management

- **Form layout:** Full-width page section without an extra outer card border or outer padding. Use stacked field groups, quiet inner dividers, and a two-column desktop rhythm that collapses to one column on mobile.
- **Scheduled time:** Show only the scheduled-time control in the Behavior form. Timezone is owned by Settings and should not appear as a separate create-form panel.
- **Recurrence section:** Render as an unframed form section with a plain section heading, segmented radio presets, and smaller muted subsection labels such as Every, On, and Day.
- **Recurrence presets:** Segmented radio labels use Monolith Blue fill only for the selected preset. Weekday choices use compact borderless labels with a visible native checkbox.
- **Reminder section:** Render as an unframed form section matching Recurrence, with a plain section heading, bordered checkbox controls, and smaller muted subsection labels such as Reminder offset.
- **Create behavior:** Keep the creation form available from the Behaviors page without making existing behavior records secondary. When records already exist, use a simple native disclosure; when no records exist, the disclosure may open by default.
- **Behavior records:** Active records are unboxed list rows separated by a single 1px Ash Line divider between adjacent records. They keep 16px padding (airy row tier), visible range-based adherence, Completed and Not Completed counts, and a per-behavior calendar sized to the row. Visible outcome stats use the same compact vertical rhythm as metadata inside Details and Settings. Lower-use behavior characteristics such as category, schedule, recurrence, reminders, and description live inside the row's Details and Settings disclosure with the edit form. Archive behavior appears at the end of that settings area and aligns to the opposite side of the Save/Cancel footer row on desktop. Create and edit forms use real field/control borders only; schedule slots use quiet row dividers instead of perimeter boxes.
- **Behavior date review:** Selecting a non-empty behavior calendar cell opens a quiet row-level review area for dated occurrence records. Date of behavior, Time of behavior, Status, and Note render as plain detail rows. Date and time are display-only. Status and Note correction controls stay hidden behind a per-occurrence Review disclosure.
- **Archived behaviors:** Archived records stay out of the active behavior feed and live behind a low-priority bottom disclosure with a count. Restore uses the primary text-action treatment.
- **Archive and restore actions:** Archive behavior uses a factual Rust Signal underlined action at the end of Details and Settings for active records. Archived records stay visible with a neutral square label and a factual Restore action using the primary text-action treatment.
- **Disclosure controls:** Native `summary` controls are the product's standard hide/show trigger button for disclosure sections and row detail drawers. Use the shared disclosure-trigger class for marker hiding, cursor, focus, and tap affordance. Use the shared indicator where a section needs an explicit opener, but omit a separate icon when the whole row is the trigger. Disclosure content spacing belongs to the disclosure pattern or the relevant row pattern, not one-off instance padding.

- **Behaviors of Opportunity (Task 4):** The Schedule section of the Behavior form has a native "Available as an opportunity" checkbox (a hidden `is_opportunity=false` posts before it). While it is on and a schedule exists, a secondary text action "No fixed schedule" clears the schedule rows; Add schedule brings one back, and turning the flag off with no schedule restores a default Daily row. With no schedule the form shows the `opportunity.no-schedule` note in Readable Ash and hides Reminder offset (its stored value posts as a hidden field). On Behaviors, running unscheduled opportunity Behaviors sit in an "Opportunity (N)" native disclosure, open by default, directly under the running list and above Not running; it is absent when empty. Their records show "Done N times" (or "Done 0 times"), average tracked time and tracking since, never an adherence percentage, and Details and Settings shows the no-schedule note in place of Scheduled and Recurrence. A scheduled Behavior that is also an opportunity stays in the running list with a muted `text-xs` "Opportunity" word beside its title, and an "Added" line when added Occurrences were Completed. Overall adherence stays scheduled-only; a muted line "+N opportunity Completed" follows its counts when N > 0. Cadence for Mac hides the choice (`allowOpportunity={false}`) until its parity task. Implementation: `components/behaviors/BehaviorForm.tsx`, `components/behaviors/BehaviorList.tsx`; test `tests/behavior-opportunity-ui.dom.test.tsx`.
- **Behaviors of Opportunity (Task 5):** Under today's date, after the day note control, a quiet underlined "Opportunity (n)" text action (`components/timeline/OpportunityBasket.tsx#OpportunityBasket`) opens a non-modal square ledger: an inline panel with a 1px Ash Line border (max width 2xl) on `sm` and wider, and a fixed bottom sheet with a top Ash Line on phones (`max-height: min(24rem, 55dvh)`, internal scroll, 16px padding, safe-area bottom padding, `z-[45]` like the bottom drawer notice). Escape or the Close icon closes it and returns focus to the trigger; there is no overlay or focus trap. Items are divided by Ash Lines: bold title, muted `text-xs` "{length} min · {Where}" and "On today", and two underlined bold `text-sm` actions, Add to today and Done now (44px tall on phones, 32px from `sm`). Add to today opens an inline selector: Exact time (native time input, suggested start) or Time window (preset select or Custom From/To), a primary Add and an underlined Cancel. Outcomes and refusals render through `<Notice>` under the item. It is absent when the pool is empty or no add action is injected. An added Timeline row shows one muted `text-xs` `opportunity.added-from` line under its title (in the row's tone on Completed and Not Completed rows), and a clean added row ends its expanded details with an underlined Remove (`OpportunityRemoveControl`), on today and in Needs decision. Design bench: `module.opportunity-basket`. Test: `tests/timeline-opportunity-ui.dom.test.tsx`.
- **Periods (Ticket 369, D35):** `components/periods/PeriodControl.tsx` (`PeriodDayControls`, `PeriodList`) and `components/periods/PeriodEditor.tsx`. Under a Timeline date, each Period that covers the day is a square chip: 1px Ash Line border, Cold Surface fill, 6px side padding, Ink `text-sm` at weight 400, truncated to one line. The chip whose editor is open takes the selected-chip fill: Monolith Blue with Bleached Newsprint text. The chip sits inside a button that is 44px tall on phones and 32px from `sm`, so the target is larger than the drawn chip; chips wrap with an 8px gap. On today only, an "Add period" disclosure sits beside "Add day note" in a wrapping row with a 20px gap and uses the same summary style (bold Readable Ash `text-sm`, 16px `CalendarRange` icon, Ink on hover and focus). An open disclosure takes the full row width. The editor is inline, never a modal: a 1px Ash Line left rule with 12px padding, max width 2xl, 12px gaps. Field labels are Readable Ash `text-sm` over the control. Label is the standard underlined text field (`lib/ui/field-classes.ts`: no box, one Ash Line rule, 24px minimum height, `text-base`), at most `sm` wide. First day and Last day are the same underlined field at a fixed 152px with tabular numerals, 44px tall on phones and 32px from `sm`; they sit side by side with a 24px gap and wrap on a narrow phone. Beside an empty Last day the line "Still going. Set a last day when it ends." is Readable Ash `text-sm`; beside a set one a secondary "Clear" text action replaces it. Note is the shared note field (`NoteField` in `components/notes/NoteEditor.tsx`): shortcut chips as secondary text actions above a bordered text area, 96px minimum height. For an existing Period it is the auto-saving `NoteEditor` without its Done action, and its saving, saved and error line sits under the text area. Save is the bold primary text action; the secondary one is Cancel for a new Period and Close for an existing one. For an existing Period a second row, above an Ash Line, holds "End today" (primary, only when the Period resolver allows it) and "Remove" (secondary); Remove swaps in place to "Remove this period" in Rust Signal and "Keep". Outcomes ("Period saved.", "Period ended today.", "Period removed.") render through `<Notice>` in italic Ink `text-xs` beside the control once the form closes; a broken rule renders as one Rust Signal sentence under the form (inline Alert notice, no label) and a stale write as the `period.conflict` notice. On Behaviors, a "Periods" section below Category counts uses the same section rule and `text-xl` heading; each row is divided by an Ash Line and shows the label at `text-base`, the dates and a one-line note in Readable Ash `text-sm`, and an underlined "Edit" text action at the right that opens the same editor under the row. In Overall adherence, the Period line is Readable Ash `text-sm` with tabular numerals under the status counts. Absent everywhere when no Period actions are passed. Design bench: `module.period-control`. Test: `tests/period-control.dom.test.tsx`.
- **Alongside (Ticket 358, D33):** Behind `CADENCE_ALONGSIDE`, hosted web only. The Behavior form's details section ends with one native select, "Can be done alongside other things" (Not answered, Yes, No), using the form's underlined `SelectField` (max width 20rem from `sm`, 24rem from `lg`). While Not answered is chosen and a guess exists, one `text-sm` Readable Ash `alongside.form-guess` note follows with a secondary text action "Use the guess" (44px tall); it fills the select, and Save behavior stores it. While Details and Settings is open, the record's `BehaviorPlaceAssist` line renders below Where inside the form instead (`whereAssist`); the same line states a guessed Where (`alongside.where-guess`, `data-where-suggestion-basis="guess"`) with Review Where and Dismiss. Ticket 383: on the web that guessed line renders whether or not Completion places is on, with the same layout; with labels off no marker line, I'm here or marker prompt renders beside it (Cadence for Mac keeps the line behind Completion places). A Timeline row whose Behavior is alongside shows one muted `text-xs` `alongside.row-label` line under its title ("Alongside" or "Alongside · a guess"; the row's tone on Completed and Not Completed rows), and its Calendar overlap cues stop; travel cues stay. No parallel lane. Without alongside data (flag off, Cadence for Mac) none of this renders. Ticket 360: the guess note shows while Not answered is chosen and either a guess exists or the question is open (`alongsideQuestionOpen`, carried as `questionOpen` on the form view); the field then carries `data-alongside-question="open"`. Implementation: `components/behaviors/BehaviorForm.tsx#AlongsideField`, `components/behaviors/BehaviorList.tsx`, `components/travel/PlaceLabels.tsx`, `components/timeline/OccurrenceRow.tsx`; test `tests/alongside-ui.dom.test.tsx`; bench `composite.behavior-form`, `composite.behavior-place-assist`, `composite.occurrence-row`.
- **Behaviors of Opportunity (Task 7):** In the Daily Brief, under the move lines, a hairline-topped section with a muted `text-xs` bold "Add for today" label lists up to two lines (`components/briefing/BriefOpportunityLines.tsx#BriefOpportunityLines`) in the move lines' ledger style: bold title, the time in tabular figures, then `brief-opportunity.reason` ("20 min free, last done 4 days ago."). A place Behavior adds a muted `text-xs` "Travel not checked." Answers are underlined text links, Yes (bold) · No · Other time, plus "Don’t suggest adding this" when offered. After an answer the line keeps its head and shows one italic outcome ("Added for today at 2:10 PM." with an upright Undo, "Not adding it today.", "Removed from today."). Other time opens the same left-ruled panel as move lines with free times, a time input with Add, and Re-plan. Refusals use the inline Alert notice with free times. Web only; shown only when the client sends `opportunity_lines_v1`. Bench: the `opportunities` state of the Daily Brief moves bench. Test: `tests/brief-opportunity-lines.dom.test.tsx`.
- **Alongside question (Ticket 360, D33):** Behind `CADENCE_ALONGSIDE`. Under the move and Add for today lines, a hairline-topped `text-sm` line asks one question, `alongside.brief-question` ("Can Red light helmet be done alongside other things?"), with underlined text links Yes (bold) · No and no typing (`components/briefing/BriefAlongsideQuestion.tsx#BriefAlongsideQuestion`). After an answer it shows one italic outcome (`alongside.answer-saved`, or `alongside.answer-already` when another surface answered first and nothing was written) and the Timeline redraws; a refusal uses the inline Alert notice and keeps Yes · No. At most one question per brief. Web only; shown only when the client sends `alongside_question_v1`. Test: `tests/alongside-question.dom.test.tsx`.

- **Connectors (Tickets 317, 444):** Behavior creation and settings on web and linked Macs group each connector under its own heading. Settings show Connectors with Hevy beside Note shortcuts, only while connector completion is available and Hevy is connected. Three native radios, Off, Chosen routines and Any workout, in that order, with Off first and checked by default. Chosen routines lists routine titles as checkboxes; a routine linked elsewhere is disabled with "· linked to <Behavior>". Muted notes give the stale-routine count, the 200-routine cut-off and that a routine workout also counts for the any-workout Behavior. Save Hevy link uses the secondary product action; results use a status or alert line. No modal.

### Navigation

- **Desktop:** Fixed dockable, hover-to-reveal sidebar (`components/layout/DockableSidebar.tsx`, state model in `components/layout/sidebar-state.ts`) shared by `AppShell` and `DesktopApp`, with quiet dividers and compact labels. Supports three states: `collapsed` (64px compact rail), `overlay` (256px temporary non-modal expansion over main content with `shadow-lg`, no backdrop, and no focus trap), and `docked` (256px permanent expansion that reserves `lg:pl-64` horizontal space in main content; `collapsed` and `overlay` both keep main content at `lg:pl-16` with zero layout shift). Header, navigation, and footer account rows share a fixed 64px icon/avatar column so collapsed and expanded icon positions match, and the scrollable `<nav>` stays mounted across transitions to preserve scroll position and navigation state. The desktop sidebar header has no bottom divider. In the docked rail, the Cadence mark and name link to `/timeline`, and the collapse control stays separate from the brand link. In the collapsed rail, the top 64px cell is the Expand navigation trigger; hovering it opens `overlay` mode while keeping the same trigger in place so clicking docks immediately, and moving the pointer outside dismisses after a 160ms delay (or immediately on Escape). Brand links use a 70% opacity state on hover and press. Active route uses Timeline Row Hover fill with Ink Black text. Inactive hover uses Cold Surface. Primary navigation rows do not have gaps between them. In collapsed state, active and hover fills apply only to the icon cell, not the full row.
- **Sidebar motion:** Width, elevation shadow, main-content dock padding, and nav/footer label opacity transition smoothly over 180ms (`ease-out`) and honor `prefers-reduced-motion: reduce` (`motion-reduce:transition-none`). Labels remain in the DOM, collapse visually to `w-0`, and stay `whitespace-nowrap` so text never wraps during rail transitions.
- **Mobile:** Do not use the collapsed rail under 1024px. Use a sticky 96px top bar with the menu button in a circle on the left and the agent avatar in the centre on the wave line (no logo); the button opens a 60vw left drawer. The header has no bottom divider at the top of the page; a 1px Ash Line divider fades in over the first short scroll distance so separation appears only when content moves underneath the sticky bar. The Cadence mark and name in the sticky header and drawer header link to `/timeline`; the hamburger remains the drawer opener. Brand links use a 70% opacity state on hover and press. The drawer keeps the same square navigation vocabulary and its header has no bottom divider. The drawer traps focus while open, locks body scroll, closes from backdrop or Escape, supports edge swipe open from the first 20px of the viewport, and supports left swipe close. The drawer may use a narrow `shadow-lg` only to separate it from the faded backdrop.
- **Routes:** Use the documented primary app screens: Timeline, Chat, Behaviors, Settings. `/analytics` is only a compatibility redirect to Behaviors. Do not copy placeholder labels from the reference screens.
- **Page banner:** Behaviors and Settings may start with the shared decorative page banner image as a full app-content-width banner with a tiny top inset and no bottom margin. Timeline keeps its own decorative image treatment and hides the visible page title below it.

Desktop signed-in footer uses the web account row geometry: 60px height,
64px icon column, square 32px initials, and a truncated display name. Collapsed
navigation retains the initials and account-name tooltip. Activation opens
Settings. Local mode keeps Local profile. Disconnect choices remain in Settings.

### First-Run Setup

- **Placement:** Timeline may render a dismissible fixed setup pop-up only while required public-launch setup items remain incomplete. It must not take space above the feed. Once the user dismisses it in the current browser, or behavior/notification/timezone setup is complete, the Timeline returns to the normal feed-first rule.
- **Structure:** Use a non-modal pop-up with a quiet header, Skip setup control, and divider-separated rows. Do not use an inline band, wizard, modal takeover, progress meter, reward language, or motivational copy.
- **Rows:** Create first behavior, Browser reminders, Timezone, and Import existing records. Each row uses a small icon, a factual status label, and an underlined text link into existing controls: `/behaviors#create-behavior`, `/settings#notifications`, `/settings#timezone`, and `/settings#behaviorlog-import`.
- **State language:** Use direct labels such as Start here, Done, Not enabled, Blocked, Unavailable, Confirmed, Review, Started, and Optional. Import is optional and must not block setup completion.
- **Permission behavior:** The setup pop-up reads browser support and permission state, but it never requests notification permission on page load. Denied or blocked notification permission is a completed onboarding decision, not a reason to keep the setup pop-up open after the other required setup items are done.

- **AI features question (advisor 4F):** Before the setup pop-up, in its place and with its frame, Timeline shows "AI features" once per account until it is answered. Quiet header and one intro sentence; divider-separated rows for Daily Brief, Advisor tips and Chat, then a bold "What they use" heading and rows for Behaviors and history ("Always"), Notes, Reminder history, and Connected calendars and Hevy. Each row has its name, a muted "On" at the right, and one muted sentence: what it does, then "If you turn it off: …". A muted line names the AI model use. The answer row sticks to the bottom of the pop-up while the list scrolls: **Continue** (primary text action) and **Keep AI features off** (secondary), with "You can turn them on later in Settings." There is no close control. Implementation: `components/onboarding/AiFeaturesApproval.tsx`; words in `lib/ui/ai-features-copy.ts`.

### Timeline Rows

- **Timeline structure:** The current day is the first forward feed section and uses the strongest date treatment. Do not show a visible Timeline page title above the feed. The transparent Cadence horse-line-and-dot image may sit directly above the feed as a full app-content-width banner with no extra top or bottom margin; the first Timeline day section remains the current day. Day transitions use the date header plus a thin divider, not boxed day sections. Needs decision is reached from a fixed lower-right button on desktop and a full-width lower safe-area button on mobile; it opens a modal rather than appearing as an inline Timeline section.
- **Outcome text:** What an answer or action did ("Moved to 11:30 AM for today. Undo", "Staying at 8:00 AM.", "Marked Completed.") is Ink italic at the surrounding text size, on its own line under the thing it answers, with any follow-up link inline. Links in it (Undo, Stop suggesting moves) stay upright, since they are actions, not outcome. Use it for every outcome, not grey or a smaller size (Emi, 2026-11-19). Errors use the Alert notice; notes use Readable Ash.
- **Daily Brief:** The existing Timeline horse carries the brief's text bubble on first opening. The square bubble overlaps the horse tail in normal document flow, uses a small square pointer, wraps and scrolls long text, and never covers occurrence status controls. It has a 44px Close action and no modal, focus transfer, or decorative motion. Since the advisor plan (`docs/DECISIONS.md`, 2026-11-16, D32) the brief may hold action lines: each proposed move is one line of text (Behavior title, "9:00 → 11:30", a plain reason) followed by plain underlined text links (Yes · No · Other time), with Accept all above two or more lines and Already did it on late items. Separation comes from spacing, weight and Readable Ash, never from boxes, outlines or filled buttons. Nothing is typed into the brief. The character is called the "advisor" in the UI; "coach" is an internal term only. Errors inside the brief use the Alert notice, never the advice line style. Since Phase 3 a Yes applies the move at once and the line then offers Undo; a line may also offer Re-plan, show an estimated length the person can correct, and, after repeated declines, "Stop suggesting moves for [item]". A refused answer (the item changed, or the time is no longer free) shows the Alert notice inside the line with the current choices. Implementation (advisor Phase 3B, `components/briefing/BriefMoveLines.tsx`): the bubble shows three parts in order: the opening, the move lines under a 1px Ash Line rule, then Travel. A line is one sentence: the Behavior title, "9:00 AM → 11:30 AM" (tabular figures), a colon and the reason, all in Ink ("Walk 9:00 AM → 11:30 AM: Your 9:00 design review runs until 10:30, so the walk fits after it."). The suggestion sentence never changes after an answer, so its reason still reads true; what the answer did goes on an outcome line below it. An optional `text-xs` Readable Ash line ("30 min is a guess · set length") follows; a pairing line (Ticket 361) whose guest's alongside value or either side's Where is Cadence's guess adds one more such note without an action, `alongside.pairing-guess` ("Alongside is a guess"), and the advisor's schedule pairing proposal shows the same note under its reason; then the links in Ink with Yes in bold, separated by " · ". Type has two sizes and three roles: Ink `text-sm` for the item, its reason and its answers; Ink italic `text-sm` for **outcome text** (what an answer did); Readable Ash `text-xs` for notes (assumptions, explainers, footer). Errors are the inline Alert notice (Rust Signal `text-sm`). Other time and a length change open an indented block (1px Ash Line left border, 12px indent) with free times as links, a native time input drawn as an underline, Move and Re-plan. A moved line keeps its sentence and adds the outcome "Moved to 11:30 AM for today. Undo"; a line answered No (or undone) leaves the brief, unless it offers "Stop suggesting moves for [item]": then it stays with the outcome "Staying at 8:00 AM. Stop suggesting moves for Vitamins", so the person sees why it was suggested before turning suggestions off. A completed line's outcome is "Marked Completed." Lines never fade: faded text reads as disabled. The brief does not label unchecked travel. Accept all sits above the lines (Undo all after it). Refusals, a stale calendar and the brief's notices use the Alert notice's inline variant: one Rust Signal sentence at `text-sm` that starts with the label ("Not changed. 5:30 PM is taken now: you moved Piano practice there…"), with no icon, and any action (Free: 4:00 PM · 6:30 PM) in Ink below. Each answer's result is said once, on the line itself; only Accept all and "Stop suggesting moves for [item]" add a one-time `text-xs` explainer. Yes opens the shared bottom move drawer (Phase 2C) whose Undo sends the brief's own Undo. The footer reads "Generated 7:02 AM. Refresh"; a refused refresh shows an inline "Not refreshed." alert and keeps the brief. The brief never expires and is not withdrawn by Timeline changes; after Close, a right-aligned "Today’s brief" text link under the horse reopens it. The bubble is full width on phones and up to 40rem wide on larger screens; Close is a text link on the title row only, and the content below scrolls within `min(34rem, 70dvh)`. Each time the brief opens it asks the server to re-check its open lines, so a line whose time was taken arrives re-planned with the cause in its reason. Bench: `/design-system?preview=module.daily-brief-moves`.
- **Mobile refresh:** At mobile widths, a downward pull from the top of Timeline moves the page down with the finger, with growing resistance, and opens a gap under the sticky top bar. A release after 100px of finger travel reloads. The gap holds the Chat thinking horse (`ChatThinkingHorse`) and the factual states Pull to refresh, Release to refresh, and Reloading Cadence and connectors. The horse stands still and fades in during the pull, and gallops once a release would reload and while the reload runs at a 72px gap. The result shows in the gap, then the gap closes. A desktop or Mac wheel reload opens the same gap. Fixed controls do not move. Reduced motion keeps the horse still and opens the gap without easing. Short, horizontal, cancelled, below-the-top, and control-started gestures retain their normal behavior. One qualifying release requests one route refresh and never mutates an Occurrence or adds offline behavior.
- **Collapsed unresolved:** Scheduled time as plain text, behavior title, Completed text-link action, and Not Completed text-link action. Rows are compact and unboxed, with collapsed time, title, and action text vertically centered within the row; do not draw a perimeter border around each behavior row. Row content keeps a compact horizontal inset on both desktop and mobile, and time, title, Completed, and Not Completed share one horizontal row when unresolved status actions are visible. Completed and Not Completed keep their minimum tap target and same-line labels; the time and title may compact and truncate before the status targets shrink. Primary status actions are visible for Needs decision rows and current-day unresolved rows. Preset time ranges show only their short label, such as Morning or Evening, in collapsed rows.
- **Timeline status actions:** Render Completed and Not Completed as inline underlined text-link controls with the check and x icons retained. Do not use boxed, filled, or outlined button chrome for these row-level status actions. Keep status action underlines consistently thin; do not use underline thickness to indicate that a row is already Not Completed. Mobile status and Save note actions should have at least a 44px tap target. Hover-capable devices and keyboard focus may add non-reflowing text emphasis as a targeted exception to the base no-bold type experiment, but should not change the action color or move adjacent actions.
- **Expanded details:** Native disclosure reveals description, category, schedule summary, and note directly on the row surface, without a grey panel, enclosing border, top divider, boxed card treatment, chevron, or separate disclosure icon. Opening a resolved row keeps Completed or Not Completed vertically centered in the summary-height line and horizontally parallel to the behavior title; detail height must not recenter the label farther down the row. The detail block uses a small left inset. Measure spacing optically between rendered text and field edges: the largest gap is the standardized 16px disclosure-row gap between the collapsed row content and the first detail label, the next-largest gap is between detail pairs, and the smallest gap is shared by detail label/value, Note label/textarea, and textarea/Save note relationships. While open, the whole occurrence row holds the same blue background used by that row's hover state. The Note textarea keeps its field border; Save note uses the same underlined text-action vocabulary as Completed and Not Completed.
- **Track time:** Active current-day and visible Needs decision occurrences expose one underlined Track Time action. Do not repeat it as a heading while idle or stopped. While a session runs, Track time becomes a static, non-underlined label above the tabular counter and timing actions. All timing text and actions inherit the occurrence row's contrast-aware text roles.
- **Resolved:** Keep resolved rows visible with distinct states. Completed rows hide primary status actions and use a full Monolith Blue fill instead of a separate status chip. Not Completed rows use the same resolved-row structure with Rust Signal fill, Bleached Newsprint text, and a collapsed Not Completed label; correction is available from the expanded row.
- **Completion feedback:** A successful user-initiated change into Completed may play one short chime. Use one actual media playback attempt for the confirmed transition; gesture preparation must not start a separate muted media element. Keep the Web Audio fallback prepared for browsers that reject delayed media. Treat the chime as state feedback, not a reward loop: no voice, no alarm tone, no repeat sound, and no sound for Not Completed or page load.
- **Needs decision:** The floating button shows the unresolved count to decide and uses Monolith Blue when the count is greater than zero. Keep the count and label on one continuous button surface without an internal divider. On mobile, the button spans the lower safe-area width and the modal becomes a full-height sheet with the same flat row vocabulary. On desktop, the modal uses a flat bordered panel. The open modal has no visible global Needs decision title, global count, Prior unresolved eyebrow, or reserved header row. Pin the close control over the top-right corner and let the first white date group start at the top of a scroll area with equal left and right modal gutters; only the date header text row may reserve space for the close control. Each date group shows the date with the per-date count left to decide underneath. Highlight prior unresolved rows with Cold Surface and thin structural lines, never red error styling. Rows decided from the modal can remain in their original prior-day group through the current local day; Completed retained rows use the full completed treatment, and Not Completed retained rows use the Rust Signal treatment with the same resolved-row structure. Do not write or imply a stored Needs decision status.

- **Routines (sub-behaviors):** `components/timeline/ParentOccurrenceRow.tsx` draws one routine slot as a normal row: time, the shared disclosure triangle (`product-disclosure-indicator`, turned 90° when open), the routine title and, while any step is Unresolved, its progress (`2/3`, completed over scheduled) in the row's time-text color, never a chip. The header is one button that opens or closes that routine. Bulk **Completed** and **Not Completed** use the same underlined text-link actions as single rows, in the same right-hand status region, with 44px targets and icon-only labels on narrow rows; they appear only where a step shows status actions and an action is injected (`parentSlotStatusAction`; web passes `markParentSlotStatusAction`, the Mac will pass its local action). A fully resolved routine takes the Completed (Monolith Blue) or Not Completed (Rust Signal) fill and shows the label instead of progress; a Needs decision routine uses Cold Surface. No fourth status color exists. Below 576px the routine title keeps the row's width: the summary drops the status reserve, a resolved routine keeps a 6.25rem reserve for its label, and the two bulk marks move to a second line, right-aligned (`parent-occurrence-row.module.css`, `data-parent-marks`). Open, the step rows are ordinary `OccurrenceRow`s under the header with a 16px indent (8px on phones), no border or box, revealed with a 180ms fade and 4px drop that reduced motion turns off. On the day-progress axis a routine takes the place of its earliest step, so routines and standalone rows keep time order; collapsed, the header stands on the axis for that step.
- **Semantic Zoom (Timeline only):** `components/timeline/use-semantic-zoom.ts` holds two layers, **Routines** (every routine collapsed) and **All steps** (every routine open). `SemanticZoomToggle` is two plain text buttons with `aria-pressed` above the first day, aligned with the ledger: the current layer in Ink without underline, the other in Readable Ash, underlined. It shows only while a routine is visible. Pinch (ctrl+wheel past a 60 delta, Safari gesture scale, or a two-finger spread past 1.25×) and Ctrl/Cmd + = / - switch one layer per gesture with a 450ms cooldown; plain scrolling never switches, and page zoom is held off only while pinching over the Timeline. A layer change clears single-routine overrides. The layer is stored per device under `cadence:timeline-semantic-zoom` and Needs decision follows it. Bench: `/design-system?preview=timeline-sub-behaviors&state=routines|all-steps|needs-decision`.
- **Connector completion (Tickets 317 and 319):** While a connector's own status event is the latest on a Completed row, a muted line under the title reads "From Hevy", or "From Hevy · 2 workouts" with several. It uses the row's time-text color, not a chip or badge. The expanded row lists each attached workout's start and end time under "Workout in Hevy" or "2 workouts in Hevy", whoever marked the row. The existing status buttons change a connector completion; there is no extra control. The Mac shows the line without workout times until Ticket 320.

### Behavior Review Heatmaps

- **Behavior review structure:** Overall adherence sits near the top of Behaviors with the active range selector directly above the overall calendar inside that same area. The overall adherence label and percentage share one adjacent, unbroken header line at desktop widths; the selected date range sits directly underneath in compact muted month-day wording. The range selector, calendar, and legend form one right-aligned desktop cluster. Review sections are unboxed report bands separated by single horizontal dividers where needed, not perimeter panel borders.
- **Calendar legend:** The overall calendar legend stays visible and vertically listed to the right of the calendar on desktop.
- **Top summary unresolved count:** When nonzero, match the Timeline Needs decision count by counting only active unresolved occurrences before the current local day, regardless of the selected Behaviors range. Hide the top summary Unresolved row when the count is zero. Current-day unresolved occurrences may still show in heatmap cells and behavior date review rows, but per-behavior and category count grids do not render an Unresolved row.
- **Completion-intensity cells:** Overall calendar cells mix Monolith Blue with Bleached Newsprint by completed share: 100% uses full Monolith Blue, 50% uses a half-strength blue, and lower shares keep fading toward the background.
- **Not completed cells:** Overall calendar cells with resolved occurrences but no completions use Rust Signal rather than the neutral completion-intensity scale.
- **Unresolved cells:** Cold Surface or background with a neutral border. Do not imply failure.
- **Grid:** Square cells, consistent gutters, no gradients, no rounded cells. Calendar cells show a compact date label on hover or keyboard focus while keeping the longer accessible label available.
- **Behavior rows:** Behavior counts use unboxed divider rows with title, adherence label, Completed and Not Completed label/value counts, MM-DD-YY tracking-since text, and a seven-column heatmap sized to the row. Values align left in the shared field column with equal vertical spacing. Category, schedule, recurrence, reminders, and description sit inside Details and Settings. Full completion is filled blue; partial states use factual diagonal marks; not completed states use Rust Signal without an added diagonal mark. The behavior tracking start date is marked with a dotted cell border when it falls inside the selected range. Non-empty behavior calendar cells open that behavior's Behavior date review area.
- **Behavior day review:** The selected day appears inside the selected behavior row as a quiet Cold Surface expansion headed by Behavior date. Do not use internal divider lines that compete with the behavior-row separators. Each occurrence uses plain text rows for Time of behavior, Status, and Note; empty notes display italic No note. Status and note correction controls stay hidden behind a Review disclosure by default. Inside the disclosure, Change status and the Completed / Not Completed actions sit on the same row when space allows, followed by accepted Note shortcut buttons and the inline Note form. Do not render an empty inspection panel when there are no occurrences on the selected behavior day.

### Export Panels

- **Range controls:** Use underlined text-action choices for 7 days, 30 days, 90 days, and All time. Selected range uses Ink Black text. Inactive range choices use Readable Ash. The archived-behavior option uses a plain checkbox.
- **Export data:** One format selector, a short guidance line, an Export options disclosure and one Download action. Default to BehaviorLog and All time.
- **BehaviorLog import:** Keep import preview sparse and ledger-like. Show privacy warnings, imported-note record counts, inline occurrence-note fill counts, and intervention preview counts before apply. High or restricted note sensitivity requires a separate checkbox acknowledgement. Do not add a generalized note browser here.

### Settings Panels

- **Page structure (Ticket 301):** Settings is four groups in a fixed order, each with a `text-2xl` level-2 title over a 1px Ash Line rule: General (Profile, Timezone, Notifications, Categories), Connections (Connected sources, Connected apps), Planning (Travel, Daily Brief) and Account and data (data controls). Inside a group, sections are unboxed and separated by one 1px Ash Line divider between neighbors, following the One-Line-Per-Boundary Rule; sections draw no perimeter or `border-y` of their own, and there is no side-by-side grid. The column is `max-w-xl`; prose stays within roughly 65ch and form controls at a compact single-column width. Body text keeps its size (`text-sm` with `leading-6`). Implementation: `components/settings/SettingsSections.tsx`.
- **Section index:** A four-link index (General, Connections, Planning, Account) sits above the groups as secondary text actions with 44px targets. It is sticky: under the 6rem mobile app header (`top-24`) on small screens and at the top from `lg`. It scrolls sideways without a visible scrollbar rather than wrapping. Anchors land below the header and index (`scroll-mt-40`, `lg:scroll-mt-16`), including existing panel anchors such as `#timezone` and `#connected-apps`.
- **Source rows:** Each connected source is one closed native disclosure row (`SettingsRow`). The summary shows the disclosure indicator, the provider's own 20px icon (decorative, `alt=""`), the source name as a level-4 `text-lg` heading, its kind in muted text, and one state line: muted when off, Ink Black when connected, bold Ink Black when it needs action. Opening the row shows the existing source panel, which drops its own heading. Rows sit between inner Ash Line dividers under the Connected sources description.
- **Drawers:** Travel, Daily Brief and Categories are drawers (`SettingsDrawer`): the level-3 `text-xl` title and the state line share a baseline row, a muted one-line purpose sits below, and one disclosure text action opens the controls ("Set up Travel" while off, "Travel settings" while on; the neutral label shows while checking). A closed drawer ends at its label, not at the 44px target's lower edge.
- **Section state:** Every row and drawer shows "Checking…" while its panel loads and "Status unavailable" on a failed read. States come from pure functions in `lib/ui/settings-sections.ts`. A row or drawer whose state needs action (needs reconnection, no calendars chosen, a Daily Brief source that needs a choice, a failed read) opens by itself once; the person can close it again. A link to an anchor inside a row or drawer opens it and holds it in place while panels above finish loading, until the reader scrolls, types or taps.
- **AI features (advisor 4F):** The Planning drawer formerly titled Daily Brief is **AI features** on web and Mac. Native checkboxes for **Daily Brief**, **Advisor tips** and **Chat**, each with an indented muted line: what it does while on, "Off. <what is lost>" while off. Then a bold level-4 **What they use**: Behaviors and history (no checkbox, always used), **Notes**, **Reminder history** and **Connected calendars and Hevy**, the same on and off lines, then the closed **Choose sources** disclosure for per-source exclusions. Source choices stay usable while Daily Brief is off. While the account has not answered the AI features question, one line says so above the switches with **Turn everything on** and **Keep AI features off** text actions. The drawer state is "Not answered yet", "On", "On · 2 of 3 features" or "Off". The bullet below describes the Ticket 306 layout this replaced.
- **Daily Brief:** Settings uses native checkboxes: **Daily Brief**, then **Plan around my connected sources** (Ticket 306), one default-off choice with an indented line naming the connected sources it covers. A closed native `details` disclosure, **Advanced: choose sources**, uses the secondary-action summary style and lists each connected source as a checkbox with an indented, `aria-describedby` statement of exactly what is sent and "Daily Brief uses it." while it is used, then the reminder-history and Notes checkboxes. There is no per-source **Allow again** button: a covered source follows its current connection. The disclosure stays factual, links to provider retention terms, and states that the model cannot change Cadence or Calendar records.
- **Profile:** Quiet label/value rows only.
- **Timezone:** One native select of IANA timezones whose selected value is the saved timezone. Each option reads as a place ("New York", "Knox, Indiana") under a region group ("Americas"), while its value stays the IANA name (`lib/ui/timezone-labels.ts`, Ticket 309); the select is the single source for "current timezone", with no separate current or browser-detected value rows and no visible label repeating the section heading. When the browser-detected timezone differs from the saved one, show one quiet muted line, "Your device is set to {place}.", with an inline secondary Use device timezone text action that updates the select; when they match or detection is unavailable, show nothing. Saving stays an explicit primary Save timezone action, with helper copy explaining the schedule impact. If the browser cannot enumerate timezones, fall back to a plain IANA text field.
- **Notification permission:** One section with a Browser notifications status value plus a single primary text action. Permission prompts must be triggered by the user, not on page load.
- **Unavailable states:** Use factual muted text for denied, unsupported, or unconfigured browser push. Rust Signal is only for an actual save error.
- **Inline results:** Save confirmations and errors are plain text lines under their form. They do not carry their own divider.
- **Saving (Ticket 303):** Checkboxes and selects save when they change; Home saves on blur or Enter. Each section has one result line (`SettingsLiveLine` in `components/settings/settings-result.tsx`), its only live region: muted or Ink Black "Saving…", then "Saved"; a failed save shows its specific error in Rust Signal ending "Your change was undone." and the control returns to its saved value. The line is visually hidden while empty and keeps its place in the section: under the status line in a source panel, after Home in Travel, under the sentences in How you travel. Controls stay enabled while they save. There is no per-section Save button except Timezone and opened forms (category editor, iCloud credentials, Hevy key).
- **Disconnect:** A source's Disconnect is a Rust Signal destructive text action, as in Connected apps. The first click replaces it in place with one line: the question ("Disconnect Hevy?"), a destructive **Disconnect** and a secondary **Cancel**, wrapping at 390 px; no modal (`SettingsDisconnect`). It follows the inline confirm line of Completion places.
- **Trust and legal:** The end of the page carries one line of Privacy, Terms and Trust secondary text links (44px targets), above Delete account. There is no Trust and legal section; `TrustAndLegalPanel` remains only for the bench and legal-content tests.
- **Account deletion:** Delete account is a plain secondary text disclosure at the very end of the page (`#delete-account`), after the legal links, so only someone looking for it finds it. It opens the existing flat single-column form unchanged: export reminder copy, a checkbox acknowledgement, typed confirmation, and a Rust Signal destructive text action, with no internal horizontal rules. The form drops its own heading there because the disclosure names it. This is the only destructive account action in the public-launch web app baseline.
- **Account and data:** Export data, Import data and Restore data use closed Settings disclosures.
- **Sign-in methods (Ticket 334, behind `CADENCE_SIGN_IN_LINKING`):** a closed row before Export. Each method is one list item divided by Ash Line: the name in bold body text, the address in muted `text-sm`, and its action on the right (wrapping below at 390 px). **Remove** is a secondary text action that turns, in place, into the question, a danger **Remove Google** and **Cancel**, with focus on Cancel, the same pattern as Disconnect. **Change address** opens a field with **Send confirmation link** (primary) and **Cancel**; the field goes read-only, not disabled, while sending. **Add Google** and **Add Apple** are primary text actions. One result line at the end. Implementation: `components/settings/SignInMethodsPanel.tsx`.
- **Mac Settings (Ticket 302):** The Mac uses the same groups, index, rows and drawers, plus a fifth group, This Mac (index link "Mac"), after Account and data, holding Local database, App updates and Setup guide. General holds Local profile, a Cadence account drawer ("Link a Cadence account" while not linked, "Account settings" when linked), Timezone, Notifications with Reminder coverage as its level-4 part, and Categories. Sources that need an account show "Link a Cadence account" as muted row state. The sync-conflict cue in the shell is a fixed 4rem bar; while it shows, the index sticks below it (`top-32`, `lg:top-16`) and anchors land 4rem lower (`scroll-mt-48`, `lg:scroll-mt-32`). There are no legal links or Delete account on the Mac.

### Login

- **Sign-in methods (Tickets 331 and 333):** `SignInMethods` renders the enabled methods from `lib/auth/sign-in-methods.ts` in the order Google, Apple, email. One method renders as a single action, as before. Two or more render as a left-aligned list with an 8px gap. Google and Apple are primary text actions and email a secondary one (44px minimum height, 16px bold, a 1em line icon before the label: a stroked Google "G", the Apple logo glyph filled with the text color, a Lucide mail icon). On Nov 14, 2026 the owner replaced Apple's black custom button with this shared style; L-024 records the open question. With Supabase not configured, each action is a disabled button. Google is the only method on in production; email shows when `CADENCE_SIGN_IN_EMAIL` is on and Apple when `CADENCE_SIGN_IN_APPLE` is on. Bench: `/design-system#ds-flow-sign-in-methods`.
- **Errors:** One accent line above the methods. The text names no provider.
- **Email sign-in (Ticket 332):** `/login/email` and `/login/confirm` share the login frame (`AuthPageShell`: logo, "Cadence", 22rem column, same top offset). The muted 18px line under the title names the step ("Sign in with email.", "Check your email.", "Sign in from your email."). Fields are a 14px label above a 44px bordered input on the background surface; the code input is monospaced with wide tracking. Each form has one primary text action (44px, 16px bold): **Send sign-in email** with the mail icon, **Sign in**. Secondary text actions (40px, muted) follow: **Send a new email** and **Use a different email** on the code step, **Other ways to sign in** on the address step. Errors are one accent line (`role="alert"`) above the form and always say what to do next. With `CADENCE_TURNSTILE_SITE_KEY` set, Cloudflare's widget sits above the request action at flexible width. Checked at 1280 px and 390 px; a long address wraps. Bench: `/design-system#ds-flow-email-sign-in`.

### Public Account Information

- **Routes:** `/terms`, `/privacy`, and `/trust` use the same square, flat product vocabulary as the authenticated app.
- **Layout:** Keep public legal/trust pages narrow, text-first, and divided by quiet rules. Use plain navigation between the three pages and simple Sign in / Open settings actions. They follow the Spacing Scale one step airier: 24px section padding in the divided stack, the standard 24px title→rule and 12px title→description, and 16px heading→content.
- **Copy:** Keep legal/trust copy factual. Explain account isolation, manual statuses, portability, reminders, and deletion without marketing claims or motivational language.

### Astro Marketing Site

- **Routes:** The marketing site lives under `apps/marketing` and implements
  `/`, `/faq`, `/examples`, `/docs`, `/about`, `/contact`, and the standalone
  `/cadent` teaser. `/standard` and `/cadence`
  remain compatibility redirects to `/`.
- **Layout:** Use full-width page sections separated by 1px Ash Line rules.
  Keep hero text unboxed and leave the next section visible in the first
  viewport. Apply the shared marketing page-gutter tokens to section, header,
  and footer bodies before max-width clamping so desktop pages keep breathing
  room at viewport edges. The homepage hero may use a two-column copy/media
  composition when the media is a direct product capture, not a decorative
  card.
- **Heading scale:** Marketing H2 headings sit one step below the prior display
  scale so secondary sections do not compete with the homepage H1.
- **Brand relationship:** The homepage leads with Cadence as the product and
  site brand. BehaviorLog is explained as the open bundle standard and
  portability layer Cadence writes and reads. Keep the existing Cadence mark,
  and use only the Cadence logo and name in the marketing header. Do not use a
  combined BehaviorLog/Cadence lockup in top navigation. Header navigation
  links use the underlined text-action convention and no bottom divider. The
  header shows the Cadence brand link, six plain links (How it works, AI
  clients, Developers, About, FAQ, Cadent), Log in, and one compact filled
  Start your record button. The logo keeps its square dimensions; below 820px
  the links move to a second row that scrolls sideways. Docs and Examples are
  footer links.
- **Footer:** Four labelled link groups (Product, Developers, Company, Trust
  and legal) beside the brand and one line of copy, then a base row with the
  copyright and the price line. Each group is a `nav` with a visible heading.
  The homepage ends with the running-horse scene directly above the footer;
  other pages show a drawn line pair with three dots there. `llms.txt` and the
  Trust evidence JSON are not footer links: agents request them by path, and
  `/docs` lists both.
- **Captures:** Product visuals are sanitized static captures of the Timeline
  and BehaviorLog bundle file set. They reuse real Cadence row language:
  scheduled time, behavior title, Completed, Not Completed, Needs decision,
  Note, and status-history authority. They do not render real account data.
  The homepage hero layers the horse illustration with sanitized Timeline and behavior-row captures positioned in CSS. The composition must stay quiet, keep the captures readable, and fit the available lane without colliding with the headline or clipping offscreen at any viewport width.
- **Illustration layers and motion:** Each horse is one image layer (`/brand/cadence-horse-head-layer.webp`, `/brand/cadence-horse-running-layer.webp`), separated from the source drawings in `apps/marketing/art`. Arcs, curves, waves, bars, axis labels and dots are drawn in code from `apps/marketing/src/scripts/scene.ts`. A horse never moves. Scroll may move small drawn parts only: the orange dot along the hero arc, and the waves, dots and bars of the closing scene. Movement stays small, never moves text, never pins a section, and is off under `prefers-reduced-motion`, where the drawings rest as built.
- **Section drawings:** Seven homepage sections carry one drawing each from `SceneArt.astro`, in the same pencil style as the two horses. Each is a still image in `/brand/scenes` with no caption or label. Where a drawing needs a line, tick, star or dot that moves, that part is drawn in code over the image and follows the same motion rules: the ruler and its dot in Plan, the dot in Record, and the lines between stars in AI clients. Drawings sit beside or under a heading, stay decorative (`aria-hidden`), and never replace a product visual. This is a working pass; drawings may change or go as the copy is cut.
- **Rust in illustrations:** The dots in the horse illustrations and section drawings keep the rust of the source drawings. This is the only place rust may appear outside Not Completed and real caution (owner decision, 2026-12-22). Rust never colors a call to action, a heading, or any other decoration.
- **CTAs:** The marketing site uses filled-button CTAs rather than the app's underlined text actions: one Monolith Blue filled primary site-wide (Start your record), a 1px-bordered secondary, and underlined links for tertiary actions. The header keeps Log in as an underlined text action. Download for Mac is a text link in the closing section and the footer, with the system requirement stated beside it. This is a deliberate marketing-register exception; the authenticated app keeps its underlined text-action vocabulary.
- **Mobile marketing examples:** Below 620px, walkthrough form fields stack and
  Occurrence actions sit below the time and title. The heatmap legend wraps when its panel is too
  narrow for both columns. The mobile hero stays inside its content lane.
- **Docs route:** `/docs` is agent-first and developer-familiar. It links to
  Markdown mirrors, `llms.txt`, `llms-full.txt`, `/data/route-manifest.json`,
  sitemap, robots, and the example bundle. Use tables for machine file indexes
  rather than decorative cards. On narrow screens, tables wrap inside the page
  width rather than causing document-level horizontal scroll. Future docs
  should grow toward Guides, Reference, Examples, Agent policy, and Schema
  history without dropping machine-readable mirrors.
- **SEO and agent readability:** Pages include canonical URLs, page-specific
  descriptions, Open Graph/Twitter metadata, JSON-LD, one H1, semantic
  landmarks, and Markdown alternate links.
- **Marketing boundaries:** No marketing cookies, analytics scripts,
  client-side tracking, mobile teaser, billing teaser, or AI coaching copy
  appears in the launch site. The header may link to the disclosed macOS
  preview release without implying notarization or broad compatibility.
- **Marketing register exceptions:** The marketing site shares the Cadence palette and IBM Plex Sans, and may additionally use: border radii (12px cards, 8px controls, pill chips), a sticky header with backdrop blur, font weights 400 to 600, a subtle two-hue page gradient, and IBM Plex Mono strictly for file names, file trees, and code samples. Decorative shadows remain banned on both surfaces. The square, flat, all-400, shadow-free rules elsewhere in this document bind the product app, not the marketing site.

## 6. Do's and Don'ts

### Do:

- **Do** use IBM Plex Sans everywhere.
- **Do** use 0px border radius throughout the app (the marketing site follows the Marketing register exceptions).
- **Do** prefer single quiet 1px Ash Line dividers over full perimeter boxes.
- **Do** keep the Timeline as the primary screen and `/timeline` as the default authenticated route.
- **Do** keep categories hidden from primary navigation and Timeline filtering.
- **Do** make mobile layouts stack vertically with comfortable 24px spacing.
- **Do** use Timeline Row Hover for active navigation, Monolith Blue for selected states and completed cells, Ink Black for primary actions, and Readable Ash for secondary actions.
- **Do** use Rust Signal for explicit Not Completed decisions and true caution states. The marketing horse illustrations hold the one named exception.
- **Do** show every error, stale state, budget stop or refused write with the Alert notice, so a person never mistakes it for advice.

### Don't:

- **Don't** use dense dashboards.
- **Don't** use gamified streaks, rewards, badges, or scorekeeping.
- **Don't** use social habit-tracking language.
- **Don't** use motivational or cheerleading copy, including from the advisor.
- **Don't** use medical dose, supply, or refill tracking patterns.
- **Don't** use quantified-self analytics sprawl.
- **Don't** use multi-user SaaS administration patterns.
- **Don't** use calendar-sync or task-manager complexity.
- **Don't** add web offline or PWA mutation flows without a scoped ticket. Desktop local writes are active under Tickets 107–113.
- **Don't** add rounded cards, soft shadows, blurred panels, gradients, glass effects, or decorative stripes.
- **Don't** use missed, failed, or punitive language for Not Completed.
- **Don't** copy the reference screen content, sample habits, route labels, or flows.

Native notification activation reuses the Timeline row. Visible feed targets
expand in place; other stored targets appear in a quiet Opened reminder section.
Per-instance disclosure IDs avoid collisions with Needs decision. Explicit
primary navigation resets scroll; refresh and day review preserve it. Setup
anchors wait for asynchronous content. Native product click/focus passed: the
intended row expanded and received focus, and Tab reached its Track Time control.
Evidence: `docs/qa/2026-08-30-desktop-lifecycle-release.md#product-notification-click-passed`.

Desktop Settings includes an optional App updates section. The local build
shows unavailable text until signed release configuration exists. Check,
install, and restart remain separate user actions. The unconfigured state
passed WKWebView QA; signed update installation remains pending.

## Category controls (Tickets 123–124)

CategoryPanel keeps its title and purpose above a native `<details>` drawer
(`product-disclosure-trigger`, "Edit N categories"). Inside, each category is one
bordered line: a 44 px `GripVertical` drag handle (`touch-none`, `cursor-grab`), the
name, and a secondary **Edit** action. The dragged line takes `bg-surface`. The form keeps
native inputs, a textarea and explicit deletion acknowledgement (Ticket 304). BehaviorList uses native Category and Sort
selects with matching counts and Clear filters. Hidden rows retain mounted drafts.


Archive note controls reuse the Behavior details textareas and underlined text
actions. Archived Behavior details display dated Archive history with Save note
and Remove note. The shared web/desktop component stacks entries vertically
and wraps actions on narrow screens. No token or navigation changes.

## Production day-progress presentation

`components/timeline/DayProgressTimeline.tsx` shares the accepted continuous axis
across web and desktop. `ExternalEventDetails` owns persistent preview and native
dialog presentation. `GoogleCalendarPanel` reuses SettingsPanel and native form
controls. Synthetic Calendar bench adapters perform no provider or account reads.
The details dialog opens during layout, before a place action focuses the destination
field inside its correction disclosure. Web and desktop share that focus order.

Calendar details lead with the travel lines (Ticket 271), then Directions, the journey mode
choice and the **Change for this trip** disclosure, then Time and Location. The first travel
line is `text-base` in the dialog and `text-sm` in the drawer, both weight 400, with the
other travel lines at `text-xs`. There is no Duration row. The drawer shows the travel lines
under the title, then the calendar and time line, the location, and one wrapping row with
the Maps link and View details. Maps links use the shared `text-link` underline; the global
anchor reset hides the Tailwind `underline` utility. The correction disclosure is a native
`summary` with the shared disclosure trigger and indicator. An expanded located Behavior row
adds the same Maps link after its travel lines. Screenshots at 1440 and 390 px:
`.intent/artifacts/t271/` (local, not committed). The source and calendar share one row, followed by Attendees,
Organizer, Conference and Attachments, then the description. A row with no value is
removed from the grid. State, Source timezone, Recurrence, Updated and completeness
lines appear only in development builds, under a "Development" label, with times in
the account timezone. The bench switches between Google, Outlook and iCloud events
and both build modes.

The production current-time dot updates on visible minute boundaries without an
SVG position transition. This avoids an animation continuing after minimization.


## Behavior planning fields

The shared Behavior form now uses native optional number/date inputs for intended duration (labelled "Default duration" before Ticket 366) and scheduled archive. Existing tokens and field styling remain. Timeline and Behaviors reuse divider-led status text for automatic archive notifications. No new visual primitive or token was introduced.


## Calendar inspection and reload (Ticket 149)

The shared Timeline uses `--calendar-overlap: #DA3278`, the owner-selected Poline
facet. A transparent 1px row border changes color during Calendar preview without
a glow or layout shift. Manual status fills and keyboard focus remain distinct.
Google Calendar markers use the bundled official provider asset.
The non-modal preview keeps bottom placement and 16px padding. Its 44px close
control centers its icon on the first title line. Explicit View details opens a
centered native dialog, capped at 40rem with 16px viewport clearance and scrolling.
Healthy freshness has no permanent label. Timeline refresh gives temporary
completion or failure feedback after Cadence and connector reads.

## Marketing connector walkthrough

`StepVisual.astro` draws the five homepage step illustrations as variants:
`form`, `timeline`, `rows`, `review`, and `context`. The `context` variant
shares the square frame and mobile stack of the others. Its static
Timeline illustration shows an event left of the axis, a behavior overlap in
`--calendar-overlap`, and event details beneath the ledger. The illustration uses
synthetic content and the bundled Google Calendar icon; it has no live controls.


## Calendar selection (Ticket 150)

The shared GoogleCalendarPanel uses a square native details field with wrapping
selected-name tags, a labeled search input, and a bounded checkbox list. Tags use
Timeline Row Hover. Controls retain 44px targets, explicit Save, and per-calendar
visibility. Escape restores summary focus. CalendarSettingsBench includes long
names and enough synthetic choices to exercise scrolling.


## Connected sources (Ticket 238)

Settings groups read-only sources in one `ConnectorLibrary` SettingsPanel: a
divider-separated list in fixed order (Google Calendar, Outlook Calendar,
iCloud Calendar, Hevy). Each source is a nested SettingsPanel with an h3 title,
a one-line kind and boundary description, a status line, and its own controls.
No new tokens, icon sets, cards, or modals. Outlook reuses the shared
`CalendarSelector` field and the Google button vocabulary. Hevy uses one labeled
password-type field that clears on submit. iCloud uses labeled email/password fields that clear on submission, a broader
credential-custody disclosure, and the same CalendarSelector. Reconnect states
retain a Disconnect action. Disconnect asks first on one inline line (Ticket 303). Desktop local mode shows each source as requiring a linked account.
Disconnect and account deletion copy name the provider-side removal step and
never claim Cadence revoked provider access.

On web Settings (Ticket 301) the library renders with `rows`: each source is a
closed `SettingsRow` with the provider's bundled icon
(`public/brand/connector-icons-source.md`), name, kind and state, and the
nested panel drops its h3 because the row summary carries the title. Desktop
Settings keeps the open list until Ticket 302.

Timeline markers name their source in accessible labels and details. Google
keeps its bundled provider asset; Outlook uses the neutral lucide calendar
glyph, not provider artwork. Recorded Hevy workouts do not render a dedicated
section under today's date title (decision 2026-11-24) and are never axis
markers or overlap cues; connection status lives in Settings, while matched
workouts appear via connector completion on linked occurrences and today's
workouts remain available for manual counting on occurrences. Non-Google
calendar status lines reuse the `calendarState` style. `ConnectorBench` and the
Day Progress fixture menu cover connected, not connected, not configured, needs
reconnection, status unavailable, desktop local, and offline states.

## Briefing workbench (Tickets 151–155)

`/design-system?preview=briefing-workbench` uses neutral bench controls and the real
horse bubble. Two columns stack on narrow screens. Voice, scope, reference, and
planner fieldsets use labeled native controls. Runs require an explicit action;
editing configuration preserves reviewed output and marks changed drafts. Inspectors expose effective
facts, omissions, planner constraints/rejections and versions. Draft storage and
exports contain configuration only. Local cases retain captured inputs, outputs and exact feedback for 30 days, with expiry enforced on access.
The Context source selector defaults to Synthetic. My account shows current access,
sign-in/Settings links, an access refresh action and authorized Behavior checkboxes.
Run comparison requires enabled briefing access. Calendar controls reflect separate
disclosure. Account mode disables save/export and clears private content and Behavior
selections on leaving the tab. Delivered comparisons remain inspectable after the
captured context's deadline, with an expired-snapshot notice. Window blur preserves
results; focus rechecks access and preserves unchanged results. Mode, account and
consent changes or failed access checks discard private output.
The shared bubble renders suggestions and trusted source links within its existing
scroll boundary. It exposes no Apply action or additional Settings controls.
The workbench header now precedes two closed native details sections: a searchable
contract glossary and preset/reference documents. Glossary entries expose stable
IDs, owning symbols and related terms. Document previews wrap and scroll within
the bench, with copyable file paths, VS Code links, downloads and original sources.
These controls use the existing neutral bench styles and never generate a comparison.


Tickets 182–183 add Days beside Compare and Saved reviews. Native date/time controls
open a no-model evidence grid. One selected day shows source limits; A/B retain
complete text below. Sequence planning displays the provider-call count before
generation. Diagnostic lane previews remain labeled and separate. Cancel preserves
completed results; storage failures show Not saved. Mobile stacks A above B.

## Recipe-scoped briefing workbench

Daily Brief is the only recipe. The development bench shows recipe/policy versions
and native checkboxes/selects for completion inputs and duration preference/fallback.
Finish timestamps remain disabled and visibly unavailable. Glossary links explain
source semantics. Configuration panels stack on narrow screens. Existing neutral
bench styles, product tokens and horse bubble geometry remain unchanged. The bubble
omits the generic partial-context caption; diagnostics live in the private inspector.

### Travel controls and occupancy (Tickets 162–165)

BehaviorForm adds an optional line-led location field. Travel Settings reuses the
divider-led SettingsPanel with native mode/navigation selects, optional base and
separate routing disclosure and foreground location permission. Calendar details
retain source location text and structured map links. Temporary travel spans use
the existing 1px magenta Timeline axis and overlap borders; markers remain at
scheduled starts. Known gaps remain unfilled. Unknown returns cannot claim full
availability. Live provider and installed native acceptance remain separate.

### Leave reminder switch (Ticket 279)

`LeaveReminderSetting` is the last item in How you travel. It follows the Daily Brief
checkbox pattern: a native checkbox in a 44px row with a 12px gap and the sentence as its
label, then an indented (`pl-7`) muted readiness block tied by `aria-describedby`. The
block is a short list (Travel estimates when off, notifications on this device with a
`text-link` to `#notifications` when not enabled, Home, where the estimate starts) and one
line naming the sources that get reminders. Status text uses `role="status"`. No new
token, colour or control. Bench: `module.leave-reminder-setting` shows web ready, web
needing setup and a linked Mac; the Travel Settings bench shows it in place.

### Next-departure line (Ticket 269)

`TravelStatusLine` in `components/timeline/DayProgressTimeline.tsx` is one paragraph at
the Timeline gutter: `--text-sm`, line height 1.25rem, weight 400, `--foreground`, at most
40rem wide, wrapping anywhere. Emphasis comes from the wording, not weight. A trip with a
time (upcoming, soon, leave now, late, head home) adds a 1px `--calendar-overlap` left
rule with 0.5rem padding, the magenta of the next trip's span (D2). Other states have no
rule. Refresh travel is the shared `text-link`, leading the sentence when the phrase
starts with it (R1) or ending it. At most one muted `calendarState` note follows. A
visually hidden polite status region carries the announcement. At 390 px the longest
phrases wrap to three rows with no horizontal overflow (`.intent/artifacts/t269/`).
Decision D13 keeps this small status size; the bench's title-size variant is gone.

### Next trip marker (Ticket 270)

Decision D13 (owner, 2026-11-06) chose a variant of bench marker A, and decision D14 (same
day) set the label's line count and the trip home's words. `DayOverlay` in
`components/timeline/DayProgressTimeline.tsx` draws it for the departure model's next trip
only, from `resolveNextTripMarkInput` and `resolveDayProgressLayout`:

- Span: a 1px `--calendar-overlap` segment on the axis from the recommended leave time to
  arrival, clipped to each day and drawn under the current-time dot.
- Leader: a 1px `--calendar-overlap` line, 14px long, perpendicular to the axis from the
  span's top end into the left rail. When the current-time dot sits within 8px of it, the
  leader starts 8px from the axis so it never runs under the dot, and it keeps its full 14px
  (D14), so it never reads as a hyphen beside the label.
- Label: at the leader's end, 2px clear, right-aligned, 11px text on 16px lines, tabular
  numbers, regular weight, in `--calendar-overlap-text` (`#C0286A`, 5.4:1 on the background;
  the `#DA3278` span color is 4.3:1, too low for 11px text). Wide layouts set it on one line,
  "Leave 9:35", and the leader points straight at it (D14). Phones (`max-width: 575px`, the
  `--next-trip-label-stack` custom property) stack one short word group per line in a 32px
  column: "Leave" over "9:35". A one-line label that would cross the Timeline's left edge
  stacks too, so it is never clipped. The trip home reads "Home 3:00" (D14). A passed time
  never shows: leave now reads "Leave now", a late route "May arrive late", a passed leave time
  "Arrive about 10:05" (or "Home about" for the trip home), and the trip home at its time
  "Head home now" (`departureMarkerRailLines`).
- Crowding: where the label shares the rail with Calendar markers, the resolver moves
  it to the nearest position clear of them. If that takes it off the leader's line, a short
  vertical segment at the leader's end reaches the label.
- The leader and label are `aria-hidden` and take no pointer events; the next-departure line
  says the same thing. Keyboard, focus and touch are unchanged. No tick, slim row or variant
  switch remains.

The product has no dark theme (`design-system.config.json`, `themes.support: none`), so a dark
system preference renders the same light tokens. Screenshots for upcoming, leave now, late
(route and clock), and head home at 1440 and 390 px, light and dark preference:
`.intent/artifacts/t270-final/`.

## Historical completion timing control

The briefing workbench reuses its native checkbox/Definition-link row for
Historical completion times. The control replaces the disabled timestamp row;
geometry, spacing, typography, square borders and responsive columns are unchanged.


## Travel budget readback (Tickets 213–214)

The private briefing workbench adds one text line to its existing account-access
panel for the local month and reserved travel spend. It uses existing typography
and wraps at 390px. No new control, token or Settings field is added.

## OAuth consent and Connected apps (Ticket 227)

`ConsentForm` uses one max-width column, native write-permission checkboxes,
plain required-read disclosure, and the existing underlined Allow/Deny actions.
Client names, account addresses, and redirect hosts wrap on narrow screens.
Optional logos load directly in the browser without a referrer. No new token,
modal, or navigation item is added.

`ConnectedAppsPanel` reuses `SettingsPanel`, divider-led grant rows, account-
timezone dates, app-named Disconnect buttons, and a closed native Recent activity
disclosure. Loading failures, empty grants, pending actions, and action results
have separate text. Controls preserve 44px targets and semantic live feedback.

## Cadence views in AI clients (MCP Apps, Tickets 377, 389 & 434–437, D44)

`packages/mcp-views/src/day.css`, `use-occurrence-rows.tsx` and one component per view. The outer frame stays host-aware
(light/dark theme, outer ground, safe-area insets) so the widget sits naturally inside
Claude, ChatGPT and VS Code, while the interior uses Cadence's own visual grammar (D44).

- **Tokens:** `--foreground` and `--muted-readable` follow the host's `--color-text-primary`
  and `--color-text-secondary` with Cadence fallbacks (`packages/ui/tokens.css`), and the
  page ground follows `--color-background-primary` (Bleached Newsprint fallback). Inside the
  card, Cadence tokens win: `--line` and `--control-line` are Ash Line, `--surface` is Cold
  Surface, `--focus` is Rust Signal, `--radius` is `0px` (square corners), Completed uses
  Monolith Blue (`#3572b3`) and Not Completed uses Rust Signal (`oklch(57.69% 0.1656 33.1)`).
- **Dark:** Cadence has no dark theme. The view carries dark-mode contrast pairs in `day.css`
  (ink/paper swapped, Monolith Blue and Rust Signal lightened for contrast) when the host
  sends `data-theme="dark"` or prefers dark mode.
- **Type:** `"IBM Plex Sans"` first, then the host's `--font-sans` and system sans. Weight
  is `400` everywhere (no bold, including `h1`). Three sizes: 18px heading, 16px Behavior
  title, 14px body, with 12px for the grey facts line; tabular numerals on times and counts.
- **Rows:** unboxed, divided by one `--line` rule, as on the Timeline. Time in grey with
  tabular figures, then the title. Facts ("Completed · From Hevy", "Alongside") are one grey
  line under them, never chips. Saved notes sit in a Cold Surface block with square corners.
- **Buttons:** primary status buttons (`Completed`, `Not Completed`) and `Save note` are
  square-cornered outlined buttons at least 44px high and wide; selected status fills use
  Monolith Blue (Completed) or Rust Signal (Not Completed) and are also written in words on
  the facts line. Secondary actions (`Note` / `Edit note`, `Cancel`) use Cadence's
  underlined-text style with a 44px tap target and no box border.
- **Date groups (Needs decision):** the date is a 12px uppercase grey heading over its own
  ruled list, 16px below the group before it. "Load earlier days" is a secondary action.
- **Behavior preview:** one Cold Surface block holds a two-column list, grey label then
  value, and the numbered steps under it, divided by `--line`. A changed row adds its
  earlier value in grey. Inputs and weekday toggles are square, 44px high; a chosen weekday
  is Monolith Blue. One primary button per state, filled Monolith Blue.
- **Adherence:** three Cold Surface figures (18px value, 12px grey label), the Period split
  in a Cold Surface block, and one 6px square Monolith Blue bar per Behavior on a hairline
  track. The bar repeats the words above it, so it is hidden from screen readers.
- **Day view v2:** the day note's label and its underlined button share a line. Move and the
  opportunity list open Cold Surface blocks. Free times are outlined 44px buttons with
  tabular numerals; "Undo move", "Remove" and "Done now" are secondary actions. The four
  row controls fit one line at 375px.
- **Alert and outcome:** one line in `--alert-signal`, label first ("Not changed."), no box
  or icon, `role="alert"`. After a note save closes the editor, one italic `--muted-readable`
  `12px` status line ("Note saved." or "Note removed.", `role="status"`) appears on that
  row until the next action. Notes and the reconnect line are grey.
- **Loading:** three grey placeholder rows and a screen-reader status. No spinner.
- **Motion:** the disclosure triangle turns in 180ms; reduced motion turns that off.
- **Words:** `day-view.json` and one `*-view.json` per later view in
  `packages/core/src/notices/catalog/`. A bundle carries its own catalog files and the
  catalog's formatter.

Bench: `/design-system?preview=mcp-day-view`, `?preview=mcp-needs-decision-view`,
`?preview=mcp-behavior-preview-view` and `?preview=mcp-adherence-view` (the shipped bundles in a sandboxed frame)
and `/design-system?preview=mcp-candidates` (Ticket 388 fixture mocks for the four approved
pre-submission views).

## Developer documentation (Ticket 229)

The Astro DeveloperLayout reuses BaseLayout, IBM Plex typography and marketing tokens. A sticky left navigation and right section contents surround a bounded prose column. The layout stacks on mobile. Native details controls, underlined links, scrollable field tables and code blocks preserve keyboard access. Copy buttons announce success or failure. The existing design-system surface catalog owns this marketing mapping.

## Agent Calendar settings — Ticket 187 (retired by Ticket 307)

`GoogleCalendarPanel` has no agent mode. Daily Brief reads the Timeline connection, so
web and linked desktop Settings show one Google Calendar panel, inside Connected
sources. `CalendarSettingsBench` provides connection-state fixtures only.

## Daily Brief recipe 1.1 bubble — Ticket 184

Recipe 1.1 briefs keep the bubble's sections and tokens. Option lines read "Suggested time".
Logging-lane tips use the "Logging tip" label. The evidence line sits under the tip with a
1px `border-line` left border and 12px indent. `DailyBriefBubbleBench` shows this state.

## Daily Brief recipe 1.2 bubble — Ticket 184

Recipe 1.2 briefs (candidate 3) group suggestions by type. Each group sits above a
`border-line` hairline with one muted label, such as "New suggested time", and a
disc-bulleted list (`list-disc`, 20px indent). A move bullet is the Behavior name and
"current → new" times, with no reason line. Suggestions without a time use the label
"Suggestion", one bullet each. Behavior names that Cadence lists in `behaviorNames` render as
compact chips (1px `border-line`, `bg-surface` fill, 4px side padding, Ink text) in the
overview, move line and tip. Weight stays 400 under the no-bold rule. A Cadence-written
"Setup tip" uses the same tip block and label style. An empty overview is omitted; an empty brief renders no bubble.
`DailyBriefBubbleBench` shows the 1.2 state after the 1.1 state.

## Daily Brief words — advisor Phase 3

The Phase 3 brief has three parts: an opening about today, the move lines, then Cadence's
travel section. The model writes only the opening (one or two sentences, at most 40 words)
and one reason per move line (one sentence, at most 30 words). Cadence decides every move
and every time; the travel section is never model text. A quiet day shows the stock opening
"Nothing needs moving today." with no model call. Any model field that fails a check (too
long, a link, an internal word, a clock time Cadence did not supply) falls back to Cadence's
stock text for that field only. Notices (`calendar_stale`, `budget_reached`,
`words_unavailable`) are Cadence's own sentences in the existing alert style; they say what
still works. The bubble no longer shows "Suggestions only. No changes were applied." The web
bubble's layout is in the web Phase 3 section (3B).

## Mark details on Timeline rows — advisor Phase 4G

Two optional text lines can appear right after a row is marked, on web and Mac alike. They
sit to the right of the item's name and wrap under it only when the row has no room. Neither ever opens a dialog by itself, and ignoring them changes nothing.

- **Done at.** A Completed mark made more than two hours after the item's set time shows
  "Done at 7:00 AM · Just now · Other time". "Done at" saves the set time; "Just now"
  closes the line and keeps the tap time; "Other time" opens one time field with Save and
  Cancel. A time range counts as late two hours after its end and offers "Done earlier?
  Just now · Other time", because it has no single set time.
- **Not-done reason.** A Not Completed mark shows "Why? No time · Forgot · Low energy ·
  Away · Chose not to". One tap saves the reason.
- **Alongside (Ticket 360, D33; web behind `CADENCE_ALONGSIDE`).** A Completed mark that
  shows no Done at line shows "Done alongside other things? Yes · No" while the
  Behavior's alongside question is open (not answered, Cadence guesses yes). The answer
  is the Behavior's setting: "Saved: it can be done alongside other things." or "Saved: it
  needs its own time." (`alongside.answer-saved`). When another surface or device answered
  since the row asked, nothing is written and the line reads the stored answer
  (`alongside.answer-already`). It shows only when the page passes an
  `alongside` action and the row carries `alongsideQuestion`, so the Mac shows nothing new
  until Ticket 363. A row shows one line at a time; Done at keeps priority.
- Answers show as italic outcome text ("Saved as done at 7:00 AM.", "Reason noted: Low
  energy."). A refusal shows one red line that starts "Not changed.". The line uses the
  row's time colour for its actions and no buttons or outlines.

How often they appear is set in one place, `MARK_DETAIL_PROMPTS` in
`packages/core/src/resolvers/status.resolver.ts`: the late threshold for Done at (120
minutes) and, for each line, the share of eligible marks that show it (1 = every time;
the alongside line is 0.5, because its question stays open until answered).
The pick is fixed per item and day. Web and Mac read the same numbers; the Mac picks up a
change with its next release.

Design bench: `module.occurrence-mark-details`.

## Advisor placement — advisor Phase 4D (option K)

On November 19, 2026 the owner chose option K for where the advisor (the horse) lives.
Built in 4E on the web Timeline and Cadence for Mac (shared components in `components/advisor/`:
`AdvisorTimelineFrame`, `AdvisorProvider`, `AdvisorParts`; transport `lib/ui/advisor.ts`).
Bench with synthetic data: `/design-system?preview=advisor&state=tip|brief|proposal|checkin|trial|refused|none`
(`app/design-system/AdvisorBench.tsx`). The design-round bench stays at
`/design-system?preview=advisor-placement&option=k`. In the interface it is called
"Advisor"; "coach" stays internal. A Mac with no account keeps the banner horse and shows
no advisor.

- **One horse.** The Timeline banner keeps its wave line and drops its horse. The advisor is a
  round "window" avatar on the page's own background, with a thin line for its edge and no
  tint (owner, November 22, 2026): the whole head shows and the neck runs out of the bottom of the circle,
  so it never looks cropped. The drawing has one vector master
  (`assets/advisor-avatar/master.svg`, approved November 22, 2026). `npm run avatar:build`
  makes the shipped files under `public/brand/advisor/`: one for each product size (40,
  48 and 120px) and screen density (1×, 2×, 3×), each at exactly its pixels, so the
  browser draws the still avatar without scaling it (owner, November 22, 2026, round 5).
  The 40px and 48px files use ink ×1.25 so they stay readable while faint.
  `advisor-768.webp` serves any other size. `AdvisorAvatar` picks the file from the
  screen's density.
- **It moves by state.** `AdvisorAvatar` (`components/advisor/AdvisorAvatar.tsx`) draws
  the state and gesture that `advisor-avatar.resolver` picks; the catalog
  (`packages/core/src/advisor-avatar/catalog.json`) lists them. Motion is small: slow
  breathing, a blink, the mane swaying from its root, the ears, and a thin arc around the
  circle while the brief is prepared. There is no dot, badge or count. Reduced motion
  shows the still drawing in every state. Bench: `/design-system?preview=advisor-avatar`.
- **On Chat.** The Chat page shows the avatar at 48px to the left of its links. Under 1024px
  the avatar is in the top bar instead. It shows
  it is working while a reply arrives.
- **Where it sits (updated December 19, 2026).** The horse is **72px** everywhere and centred on
  the wave line. On desktop and the Mac it straddles the top wave banner and scrolls with the
  page. Under 1024px it sits in the centre of the sticky 96px top bar, which carries the wave
  line, and stays in view. Exact-size WebP renditions exist for 40, 48, 60, 72, and 120px
  (`npm run avatar:build`).
- **Speech pill and dynamic label (updated November 24, 2026).** There is no inline line under
  today's date (`AdvisorDayLine` removed) and no `"Advisor · 1 new"` text. When the advisor has
  something waiting (an unread brief, a schedule question, a trial check-in, a notice, or an
  unanswered tip) and the panel is closed, the `"Advisor"` label hides and a rounded speech pill
  with a tail shows a concise teaser (`advisorBubbleTeaser`) pointing into the panel:
  - Desktop and Mac: side-by-side to the right of the 72px horse, with a left-pointing tail.
  - Phones: directly below the top bar, with an upward-pointing tail. It scrolls with the page.
  - When nothing is waiting (or while the panel is open), the speech pill disappears and the quiet
    `"Advisor"` label sits below the horse.
  - The brief is not drawn on the Timeline any more: it renders inside the panel's "Today’s
    brief" section with no frame or Close. Opening the panel counts it as read for that day
    on that device, and the speech pill moves on to the next waiting item if any.
- **The panel.** Tapping the horse or speech pill opens it. It holds a large avatar and the name,
  then these sections, separated by thin rules:
  - Today's brief
  - Needs your answer (schedule proposals: "Try for two weeks · Change for good · No")
  - Today's tip, with all four reactions and a "See past tips (N)" link when tips were shown in
    the last 7 days; tapping it switches the panel to a Past tips view (with "← Back", "Why
    this?", and any tip action link, without reaction buttons)
  - Trying for two weeks
  - Chat with the advisor (an underlined link)
- **Panel width.** From 1280px wide, the panel is a 26rem column on the right, and the Timeline
  narrows beside it so the status links stay usable. Below 1280px, which includes a typical Mac
  window and phones, the panel fills the window and its text column is capped at 36rem. "Close"
  returns to the Timeline.
- **Styles.** The usual text styles apply. Italic is only for outcomes, grey only for small
  notes, and one red line only for errors. Advice never uses the Alert notice.

## ChatGPT plan card and Daily Brief plan states — Ticket 299

Mac only, and hidden: Cadence for Mac renders none of this unless its build sets
`VITE_CADENCE_CHATGPT_PLAN=1` (owner decision, November 12, 2026). The web app never does.

- **Card:** `ChatGptPlanCard` (`components/briefing/ChatGptPlanCard.tsx`) is a
  `SettingsPanel` titled "Use your ChatGPT plan", placed in Planning after the Daily Brief
  drawer (`chatGptPlanControls` in `apps/desktop/src/settings-screen.tsx`). States:
  disconnected, connecting (one secondary "Cancel ChatGPT sign-in"), connected with plan
  usage, plan usage off, reconnect. Connected states use the Settings `dl` pattern for the
  ChatGPT email (wraps anywhere) and the Daily Brief line: Ink Black for "Using ChatGPT plan",
  the accent text color when plan usage is off or a reconnect is needed. Actions are one row
  of 44px buttons that wraps at narrow widths.
- **Continue with ChatGPT:** `ContinueWithChatGptButton` follows OpenAI's black button
  format: Ink Black (`bg-foreground`) fill and border, Bleached Newsprint
  (`text-background`) text, square corners, 44px tall, `data-oai-siwc-button`. It and
  Continue with Apple on Login (Ticket 333) are the only filled buttons of this kind,
  because their providers' approved formats require them; every other action keeps the
  underlined-text styles. OpenAI's ChatGPT logo is not added yet (L-019);
  the wording is OpenAI's.
- **Confirmation:** after the first connection with plan usage, a Cold Surface block with a
  1px Ash Line border shows "You’re using your ChatGPT plan" as a part heading, one
  sentence and a primary "Got it". It is inline, not a modal, and never shows again on
  that Mac.
- **Daily Brief bubble:** a plan brief ends with a hairline-topped `text-xs` line, "Using
  ChatGPT plan", and an underlined "Manage usage" text action with a 44px target. With
  plan usage off it ends with one muted sentence and Continue with ChatGPT. Plan failures
  use the error state: the usage-limit notice puts a primary "Manage usage" before the
  secondary "Try again"; reconnect offers Continue with ChatGPT; not eligible offers no
  action. Actions sit in one wrapping row.
- **Bench:** `ChatGptPlanCardBench` and `DailyBriefPlanStatesBench`
  (`app/design-system/DailyBriefBench.tsx`) show every state at 352px.
