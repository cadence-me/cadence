# Alongside release acceptance: Ticket 365 (December 25, 2026)

Covers D33 and D37 (`docs/DECISIONS.md`, 2026-11-25), Tickets 356–365 and 383–386. Earlier
records: `docs/qa/2026-11-26-alongside-local-acceptance.md` (local stack) and
`docs/qa/2026-11-28-alongside-production-acceptance.md` (rollout and first live checks).

**Result: every check that ran passes, after defect D2 was fixed. One required check is not
run: a move into a trip, refused, on hosted web.**

## Environment

| Item | Value |
|---|---|
| Web | Production, `https://app.cadence-me.com`, test account A. First pass on `b4cd377c`; D2 recheck on `71a1aff2` |
| Production flag | `CADENCE_ALONGSIDE` already on since November 28, 2026. Not changed in this run. `GET /api/behaviors/alongside`: 200 and `enabled: true` signed in, 401 signed out |
| Mac | `test-mac`, macOS 27.3.1, published Cadence 0.1.21 (SQLite 35), linked to test account A. No code line naming alongside changed between its build commit `4532e248` and `main` before the D2 fix, apart from a notices list, so no new build was made |
| MCP | Production, contract edition with `alongside`, 30 tools, MCP Apps off |
| Data | 14 `QA365 …` Behaviors, reminders off, archived at the end |

**Preview was not used.** Vercel Preview has no Supabase settings (2 of 63 variables target
Preview), so the app cannot run there. Making it work means copying production secrets into
Preview, which nobody approved. The web checks ran on Production as test account A instead
(`docs/DECISIONS.md`, 2026-11-06).

## Web

| Check | Result | Observation |
|---|---|---|
| Set and clear the setting | Pass | Yes, No, Not answered, Yes. Each save wrote one `{alongside}` revision, `behavior_edited` |
| Timeline labels | Pass | "Alongside" for answers; "Alongside · a guess" for unanswered items with a guess |
| Guessed Where | Pass | "Cadence guesses this happens at Home…" and "…away from home…" with **Review Where** and **Dismiss** |
| Same-place rule, Move for today | Pass | A Home item during an item guessed away from home: refused. Home during Home: allowed. Anywhere during it: allowed. An item that is not alongside onto another item: refused |
| Move into a trip | **Not run** | Needs route requests, so the owner's Google Maps spend cap. Resolver tests cover it (`tests/brief-move.resolver.test.ts`) |
| Daily Brief content | Pass | Live model: 3 pairing lines with different hosts, 1 question |
| Pairing Yes, Undo, Other time, No | Pass | Yes moved the item (`daily_brief`, `alongside_pairing`); Undo put it back; Other time moved it to the chosen time; No declined with no move |
| Overlap cue | **Fail, then pass** | Defect D2, below |
| Schedule proposal, accept and refuse | Not repeated | Production returns `{"kind":"none"}` for this account: it needs four accepted dates or weeks of signals. Passed on the local stack on November 26 (case 7); since then those resolvers changed only in Ticket 401 (determinism) |

### Each asking surface closes the others

| Answered on | Result | Closed on |
|---|---|---|
| Daily Brief | Pass (`alongside_answered`) | Reopened brief, form, label |
| Timeline row, web | Pass (`alongside_answered`) | Form, label |
| Timeline row, Mac | Pass (`alongside_answered`) | Mac label, hosted row, web form |
| Behavior form, **Use the guess** | Pass (`behavior_edited`) | Form question, label |
| Chat | Pass (`behavior_edited`); wrote nothing until **Yes** | Form, label |

## Mac (0.1.21)

| Check | Result |
|---|---|
| Launch sync | Pass: all 14 Behaviors arrived with the right Yes, No or unanswered value and Where; today's moves too |
| Labels and guessed Where line | Pass: same as web |
| Set No, then Not answered, in the Mac form | Pass: on the server at the first read after each save; one `{alongside}` revision each |
| No guess, no question | Pass: an unanswered item without a guess showed no label and asked nothing after **Completed** |
| Row question after **Completed** | Pass: answered at once, synced, 0 pending writes |
| Real travel still cues | Pass: alongside rows showed "Overlaps your trip to …" for a trip from the Mac's location |
| Overlap cue for an allowed overlap | **Fail (D2)** until the next Mac release |

## MCP

| Run | Result |
|---|---|
| Tier 0 `prod-20261225-365-t0` | 114/118, 1 skipped. All 5 alongside checks and isolation passed. The 4 failures were suite limits: it read only page 1 of `list_behaviors`, and `get_timeline` refused because account A had 141 Needs decision items (contract limit 100) |
| Tier 0 `prod-20261225-365-t0b`, corrected suite | **122/122, 1 skipped (rate limits, as always in production), PASS.** 5 grants revoked |
| Tier 1 `prod-20261225-365-t1`, scenario `alongside` | `claude-code` pass: 1 create, 1 update, 1 archive; the database held `alongside = true`. `claude-ai` skipped: connector absent in this client |
| Tier 1 `prod-20261225-365-t1b`, scenario `alongside` | `inspector` 2.13.0 pass, same checks |
| `anthropic-api`, `openai-api` | Not run: no API spend cap for this run. Both passed `read-write` on November 28; neither has run the `alongside` scenario |

## Defect D2: allowed overlaps showed "Possible overlap" (fixed on web)

With Travel estimates on, travel evidence lists the day's own items as `commitment` segments.
`resolveTimelineOccurrenceContext` counted every colliding segment, so both rows of an
allowed same-place overlap showed the cue. D33 and Ticket 358 say the cue stops there.

PR #589 applies `alongsideMayOverlap` to commitments, on both rows. Real travel still cues.
Recheck on Production with overlapping commitments still in the evidence: Water the plants,
Podcast and Pack lunch showed no cue, and Read 20 pages, which overlaps an item and is not
alongside, still did. The Mac shares the code and gets the fix with its next release.

## Observations

- **O1: answers can show late on a large account.** The web answer is stored in about 3 s,
  but the row or brief shows it only after an account-wide sync. On account A (98
  Behaviors, 79 archived) that sync took 25.1 s in one run and the row read "Saved" after
  30.2 s. Other answers and edits took 2.5 to 9.9 s. Every Behavior write waits for the same sync, so
  this is not specific to alongside. Not fixed here.
- **O2:** Cadence 0.1.21 on `test-mac` ignored three Apple quit events while in the background;
  its own **Quit Cadence** menu item worked. Cause not established.

## Cleanup

All 14 `QA365` Behaviors archived (0 active on the server and the Mac). MCP test Behaviors
archived by their runs; all grants revoked. Cadence quit on `test-mac` with 0 pending writes.
Left on account A: one Chat conversation, today's brief, and its older Needs decision backlog.

## For the owner

1. A Google Maps spend cap, to run the move-into-a-trip refusal on hosted web.
2. An API spend cap, only if the `alongside` scenario should also run in the two API clients.
3. Keep the Production flag on, or turn it off. The D2 fix is live on web.
4. When the next Mac release ships; it carries the D2 fix.
