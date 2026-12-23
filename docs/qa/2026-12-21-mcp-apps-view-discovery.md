# MCP Apps view discovery and ranking (Ticket 388, D44)

Date: December 21, 2026. Ticket 388. Owner approval: `docs/DECISIONS.md`, 2026-12-21, D44.

## 1. Candidate ranking and cut line

Evaluated Ticket 382's list plus every read/write tool in `docs/MCP_CONTRACT.md` (contract 1.8.0, including Periods). Every candidate obeys D36: phone-width first (375px), no external network requests, under the 1,048,576-byte HTML resource cap, clean text fallback on text-only hosts (such as consumer Gemini today), and zero excluded private data (no Google Calendar events, travel, leave times, Daily Brief text, or location).

| Rank | Candidate | Prompt / trigger | Reads & writes (missing noted) | Scopes | Text-only fallback | Size & phone-width check | Cut line & reasoning |
|---|---|---|---|---|---|---|---|
| 1 | **Needs decision triage** (`Ticket 424`) | "What still needs a decision?" / earlier-items line in Day view | New `show_needs_decision` read adapter; writes `set_occurrence_status`, `set_parent_occurrence_status`, `update_occurrence_note` | `cadence.read`, `cadence.occurrences.write` | Date-grouped list of earlier unresolved Occurrences | Compact date headers + "Load earlier" chunking; fits 375px | **Before submission** — Highest daily value alongside Day view; reuses Day view row patterns and scopes. |
| 2 | **Behavior preview & create/edit** (`Ticket 425`) | "Create a daily stretching habit at 8am" / "Set up my morning routine" | New `preview_behavior` read validator (`list_categories`, `get_behavior`); writes `create_behavior`, `update_behavior` | `cadence.read`, `cadence.behaviors.write` | Structured schedule summary + confirmation prompt | Compact key-value preview + targeted inline edits (title, time, weekdays); fits 375px | **Before submission** — Showcase creation workflow for directory listings; enables safe visual confirmation before writing. |
| 3 | **Weekly / range adherence review** (`Ticket 426`) | "How did my week go?" / "Show my adherence this month" | New `show_adherence` read adapter over `get_adherence_summary` (read-only) | `cadence.read` only | Overall & per-Behavior counts and rates | Horizontal proportion bars, 7d/30d pills, Period split callout, cap at 8 rows + "Show all"; fits 375px | **Before submission** — Read-only (zero permission friction), answers the #2 habit question, strong directory screenshot. |
| 4 | **Day view v2 controls** (`Ticket 427`) | "Show my Cadence day" (day-note edit, Move/Undo, Opportunity add/remove) | `show_day` v2 (`ui://cadence/day/v2.html`); writes `update_day_note`, `move_occurrence_for_day`, `revert_occurrence_move`, `add_opportunity_occurrence`, `remove_opportunity_occurrence` | `cadence.read`, `cadence.occurrences.write` | Same day JSON; text tools handle day notes, moves and opportunities | Collapsible day-note edit, Move disclosure with 3 free-time chips, footer Opportunity drawer; avoids per-row clutter on 375px. Tracked time deferred (not in `get_timeline`) | **Before submission** — Makes the primary daily card meaningfully interactive while keeping 375px calm. |
| 5 | **Periods manager** | "Mark this week as Travel" / "End my Sick period today" | `list_periods`, `create_period`, `update_period`, `end_period` (no delete over MCP, D35) | `cadence.read`, `cadence.occurrences.write` | Active & recent Periods list | Compact list with "End today" and inline "+ New Period"; fits 375px | **After submission** — All tools exist in 1.8.0, but Periods are occasional rather than daily. |
| 6 | **Behavior library & lifecycle** | "Show all my habits" / "Pause running until Jan 5" | `list_behaviors`, `list_categories`, `pause_behavior`, `resume_behavior`, `end_behavior`, `archive_behavior`, `restore_behavior` | `cadence.read`, `cadence.behaviors.write` | Filtered text list of Behaviors | Filter pills defaulting to Running + per-row Manage disclosure | **After submission** — Helpful for catalog cleanup, but most chat turns target one Behavior. |
| 7 | **Behavior detail inspector** | "Show details for Morning Skincare" | `get_behavior`, lifecycle writes | `cadence.read`, `cadence.behaviors.write` | Full Behavior definition as text | Shares card layout with #2 | **After submission** — Unify with #2's Behavior card pattern later. |
| 8 | **Multi-day / week timeline** | "What's on my schedule this week?" | `get_timeline` (up to 14 days), Occurrence writes | `cadence.read`, `cadence.occurrences.write` | Day-by-day text schedule | 7-day strip switching one day list (never a 7-column grid on 375px) | **After submission** — Better as a future date-strip upgrade to Day view. |
| 9 | **Opportunity picker** | "I have 20 free minutes, what can I do?" | `list_behaviors(is_opportunity=true)`, `add_opportunity_occurrence` | `cadence.read`, `cadence.occurrences.write` | List of running Opportunity Behaviors | Duration-first rows with "Log done" and "Add to today" | **After submission** — Power-user delight; secondary for initial launch. |
| 10 | **Search & history explorer** | "Find my notes mentioning knee pain" | `search`, `fetch`, `list_occurrences`, `list_day_notes` | `cadence.read` only | Native assistant prose synthesis + web links | Capped at 20 results; prose beats an iframe table | **Not planned** — Keep as native chat text. |

## 2. Visual grammar and typography direction (D44)

The owner directed that MCP views stay **host-aware on the outside** (light/dark theme, outer background, safe-area insets) while using **Cadence's own visual grammar inside the card**:

- **Corners & dividers:** square corners (`0px` radius, not host `--border-radius-md`) and 1px Ash Line hairlines.
- **Surfaces & notes:** Cold Surface inline blocks for day notes, occurrence notes, and summary panels.
- **Typography:** no-bold (`400`) weight throughout, tabular numerals for times/counts/ratios, and underlined secondary text actions (`Note`, `Edit note`, `Cancel`, `Move`, disclosure links) with 44px touch targets.
- **Semantic colors:** Monolith Blue (`#3572b3`, lightened in dark mode) for Completed and primary actions, and Rust Signal (`oklch(57.69% 0.1656 33.1)`, lightened in dark mode) for Not Completed and caution states, instead of letting host inverse-fill variables override status states.
- **Inline `IBM Plex Sans` `.woff2` evaluation:**
  - Because Cadence uses weight `400` only, a single Latin-subset `IBM Plex Sans` Regular `.woff2` is ~18–22 KB raw (~24–30 KB base64 inlined).
  - The current single-file Day view bundle (`lib/mcp/apps/day-view-html.ts`) is 247 KB raw (67 KB gzip), leaving ~800 KB of headroom under the 1,048,576-byte cap.
  - **CSP caveat to verify during Ticket 378:** MCP Apps views declare `csp: { connectDomains: [], resourceDomains: [] }`. Before committing a binary `.woff2` asset, verify whether Claude, ChatGPT, and VS Code permit `data:font/woff2` under their sandboxed iframe `font-src` policy; until then, `font-family` puts `"IBM Plex Sans"` first ahead of host/system sans fallbacks.

## 3. Bench mocks and required host list

- **Bench mocks:** `/design-system?preview=mcp-candidates` (`app/design-system/McpCandidatesBench.tsx`, 404 in production) renders fixture-only interactive mocks of #1–4 across Light/Dark, Cadence/Claude host ground, and 375px Phone / 720px Desktop widths.
- **Required hosts (Ticket 378 update):** Owner approved adding **ChatGPT Mobile** and **Gemini Mobile** to the required acceptance matrix alongside Claude web/Desktop/mobile, ChatGPT web/desktop, VS Code Copilot, and Gemini web Developer Mode (with Cursor and Microsoft 365 Copilot tracked as secondary).
