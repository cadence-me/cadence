# Launch narrative

Status: accepted by the owner on November 13, 2026 (`docs/DECISIONS.md`, D30, Ticket 327).
Revised December 17, 2026 (D41, Ticket 415): audience decided, claim 3 reframed, the
product changes since November 13 added, and open-source wording kept low.

This file is the one source for what Cadence says about itself in public. Every
public surface derives its copy from it: the marketing site, store and directory
listings, developer docs, the README, social posts and reviewer submissions.
Privacy, Terms and Trust state the limits of the same claims.

It does not change in-app copy. `PRODUCT.md` still governs the product voice.
It does not change what is built. A claim here is publishable only when its row
in "Claims" says the proof is live.

This repository is public, so this file is public. Pricing work and company
roadmap stay out of it.

## Positioning

Cadence is a **behavioral remodeling assistant**.

- **Behavioral remodeling** is the purpose: a person deliberately changes what
  they repeat.
- **Adherence** is the measure: the share of decided Occurrences marked
  Completed.
- **Assistant** is the role: Cadence arranges the day, keeps the record and
  reports on it. The person decides what to change.

Do not call Cadence a coach, a habit tracker, a task manager or a productivity
app. "Tracker" may describe one function, never the product.

The earlier positioning, "a record for changing what you repeat" with
BehaviorLog portability as the headline, is retired. Cadence still exports
BehaviorLog. The standard is now supporting evidence, not the product's purpose.

## Core sentence

Cadence puts your recurring behaviors and your calendar on one timeline, records
what you did, and makes that record available to the AI you already use.

The sentence stays. Under claim 3, the weight moves from "AI can read it" to what the
record holds (D41.6).

## Three claims

1. **Plan the day on one screen.** Behaviors, calendar events and leave times
   appear together. The interface shows as much of the day as one view can carry
   and nothing that competes for attention.
2. **Record what happened with little effort.** Each Occurrence is Completed, Not
   Completed or Unresolved. Activity recorded in a connected service can complete
   a linked Behavior. Unresolved is never treated as failure.
3. **A record worth reasoning about.** The record holds what a calendar and a
   checklist do not: each Behavior beside the day's calendar and leave times, an
   explicit decision for every Occurrence with Unresolved kept apart, adherence with a
   stated definition, and completions taken from recorded activity. Cadence's Daily
   Brief and Chat work from it, and so can Claude, ChatGPT and other MCP clients.
   Changes wait for the person's yes. Exports remain complete.

Lead claim 3 with the contents of the record, then name who can read it. MCP access
alone is not a difference: several trackers offer it (audience report, Ticket 328).
The record still leaves Cadence whenever the person wants.

## Register

Two registers exist. Do not mix them.

| Register | Where | Rule |
| --- | --- | --- |
| Product voice | In-app copy, user guide, notifications | `PRODUCT.md`, unchanged: clear, warm, brief, no promotion |
| Marketing voice | Marketing site, listings, social, press | Promotional copy is allowed. It is elegant, scientific and philosophically serious |

Marketing voice rules:

- **Describe mechanisms, and cite them.** Self-monitoring, cues, feedback and
  if-then planning have published evidence. Name the mechanism and the source.
- **Define every measure.** State how adherence is calculated wherever a number
  appears.
- **Promise no outcome.** Cadence measures adherence. It does not claim to raise
  it, form a habit in a fixed number of days or improve health.
- **State a limit only where a claim would mislead without it.** One short line, next
  to the claim it qualifies. No stacks of disclaimers, no fine-print sections that
  repeat Privacy and Terms (D41.5).
- **Name the reader by situation, not status.** "More recurring commitments than
  attention to track them", not "high performers".
- **Keep the domain terms exact:** Behavior, Occurrence, Completed, Not
  Completed, Unresolved, Needs decision, Adherence.

Words to avoid: hyper-optimize, maximize, high-performing, peak, unlock,
supercharge, hack, crush, streak, coach, effortless, revolutionary, AI-powered.

Words that fit: adherence, remodeling, attention, cognitive load, deliberate,
evidence, record, practice, cadence, review.

Illustrations of the register, not approved copy:

- "Most of a day repeats. Cadence makes the repeating part visible, then
  measurable."
- "Attention is limited. Cadence carries the schedule so attention can go to the
  work."
- "A record your assistant can read is a record you can reason about."

`docs/research/behavioral-adherence-design-research.md` is the starting evidence
base. Its citation markers are broken. Find and read each source again before
citing it in public. Citations and defined measures are a commitment for marketing
copy (D41.7); re-verifying the sources is its own task.

## AI and agents

Since D32 Cadence has its own AI surfaces, and outside AI clients still reach the same
record. Describe both, in this order: the record (claim 3), Cadence's own assistant
surfaces, then outside clients.

- **Inside Cadence.** The Daily Brief plans today and can move an Unresolved Occurrence
  to another time today on the person's Yes; the Behavior's schedule stays. Chat is its
  own page: the person asks about their record and changes it in plain words, and
  changes wait for a Yes. The advisor (the horse) gives short advice counted from the
  person's own record. Research claims come only from reviewed advice cards.
- **Outside Cadence.** Claude, ChatGPT and other MCP clients connect to Cadence's MCP
  server and work with the record on the person's own AI plan. Plugins for Claude and
  ChatGPT exist; until a directory approves them, say "connect by URL".
- **Names.** Cadence is the "assistant". The character is the "advisor". "Coach" stays
  an internal word and never appears in public. The outside tool is an "agent" or "AI
  client".
- Do not claim "use your ChatGPT plan" inside Cadence. That path is hidden
  (`docs/DECISIONS.md`, 2026-11-12).
- MCP Apps (the "Cadence day" view inside Claude and ChatGPT, D36 and D38) is a beta
  launch feature (D41.9). Its copy is drafted below and published once the flag is on in
  production.
- One limit line where AI access is claimed: changes need the person's yes, and Calendar
  events, travel data and Daily Brief content are not shared through MCP. Check the
  exclusions against `docs/MCP_CONTRACT.md` before publishing; Periods and day notes
  are now readable over MCP.

## Price

Public statement: "Cadence is free during the beta. It will not stay free."

Name no price, tier or usage limit in public until a billing decision is
recorded. This replaces "Cadence is currently available without charge."

## Platforms

The narrative is written for four surfaces: web, Mac, iPhone and AI clients. An
Android app is possible later.

- Web and the Mac download exist today.
- An iPhone app and a Mac App Store listing are intended near launch. Neither has
  tickets. Copy may be drafted for them now. No public claim, badge or store page
  goes out before the app ships.
- Write every claim so it reads correctly on a phone-sized listing as well as on
  the site.

## Open source

The repository is public and MIT-licensed, but whether Cadence stays open source is an
open question for the owner (D41.4). Copy must not oversell a direction that may change.

- Do not lead with open source on any marketing surface, listing or social post, and do
  not promise that Cadence will stay open.
- Where a reader needs it (the README, `/developers`, Trust), state the current fact
  plainly: "The source is public on GitHub." Nothing more.
- Trust rests on what Cadence does with the record: explicit decisions, changes only on
  the person's yes, complete exports, and the Trust page.

## Outside launch copy

- Other company products and Cadence's place among them.
- Health, treatment and medication claims. Adherence stays general. Ticket 246
  decides the wording of "not a medical dosing app".
- Recovery outcomes, sobriety claims and any named recovery program or fellowship.
  Copy for people in recovery describes the daily record only (see "Audience").
- "Use your ChatGPT plan".
- Any price.
- Android, until there is a plan for it.

## Audience

Decided December 17, 2026 (D41.1–D41.3), from the Ticket 328 report. These are
hypotheses until interviews confirm them; no interviews have run yet.

| Wave | Reader, named by situation | Copy |
| --- | --- | --- |
| Beta (web, Mac, AI clients) | **Primary:** professionals who already use AI agents and have more recurring commitments than attention to track them | The main copy |
| Beta | Time-pressed parents in professional jobs | Main copy, one example changed |
| Beta, small test | People who train to a plan in Hevy | Main copy, one example changed |
| Beta | People following a protocol, and self-trackers, who want a dependable daily record inside their own remodeling scheme | Describes the record and adherence; no health or outcome claim |
| Beta | People in recovery who keep a daily record of what they did | Describes the daily record and its privacy; no treatment, sobriety or outcome claim; names no program or fellowship |
| After the iPhone app | Self-improvement practitioners, including "the practitioner the streak failed" | Phone-first copy |

No separate campaign addresses executives: senior people in technology and finance are
already inside the primary group, and the evidence for reaching them directly is thin.

Validation: ten or more interviews across the beta segments, with at least one slot
each for protocol followers, self-trackers and people in recovery. The guide and
outreach are drafted by an agent; the owner runs the calls. Revisit this table after
the interviews or 30 days after the first directory listing, whichever comes first.

## Surface roles

| Surface | Reader | Job | Leads with |
| --- | --- | --- | --- |
| Homepage | Prospective user | Persuade | Claims 1 and 2, then 3 (record first, then who reads it) |
| About | Curious reader | Explain the idea | Positioning and evidence |
| App Store listings (planned) | Someone browsing a store | Describe within store limits | Core sentence, claim 1 |
| Claude and ChatGPT directories, MCP registries | Someone browsing a directory | Describe within listing limits | Claim 3 |
| `/developers` | Builder | Enable | The MCP contract |
| README | Contributor, developer | Orient | What Cadence is, then architecture; open source stated as a plain fact, not a headline |
| Privacy, Terms, Trust | Reviewer, cautious user | Disclose | The limits of each claim |
| Social | Stranger | Attract | One claim per post |
| In-app copy, user guide | User | Operate | Product voice, unchanged |

## Claims

A public claim needs a row here. "State" was refreshed from repository records on
December 17, 2026 (`main` at `232ff6be`, plus `STATUS.md` and its archive). Production
was not checked for this revision except where a row says so. Verify each row before it
is published; the site rewrite (Ticket 246) does that check for every claim it uses.

| ID | Claim | Proof | State and limits |
| --- | --- | --- | --- |
| C1 | Behaviors and calendar events on one timeline | Read-only Google, Outlook and iCloud Calendar | Google live, now through Google's Calendar MCP server (Ticket 187, November 25). Outlook and iCloud passed on production web and Mac 0.1.10, November 11–12; an iCloud event on the Timeline is not yet seen on production |
| C2 | Leave times and leave reminders | Tickets 260–283 | Live on web and Mac. Production setting of the reminder job not checked. Weather margin off |
| C3 | Works offline on the Mac | Cadence for Mac | Current release 0.1.21, December 19 (`desktop-stable` checked December 19). macOS 14 not tested |
| C4 | Each Occurrence takes an explicit decision; Unresolved is never failure | Status rules | Live |
| C5 | A recorded workout completes a linked Behavior | Connector completion (D28), Hevy | On in production since November 13. Needs Hevy Pro; opt-in per Behavior |
| C6 | Adherence over 7, 30 or 90 days | Behaviors review | Live |
| C7 | A Daily Brief that plans today and moves Unresolved items on a Yes | Tickets 146–148; D32 Phase 3A | Live. Sends disclosed context to a model provider; P-059 to P-061 open |
| C8 | Claude, ChatGPT and other MCP clients read and change the record | MCP server | Live since October 29. Production checked December 19: `https://app.cadence-me.com/mcp` serves contract 1.9.0; OAuth metadata lists scopes `cadence.read`, `cadence.occurrences.write`, `cadence.behaviors.write`. Writes need confirmation. No deletes. Calendar, travel and Daily Brief content excluded |
| C9 | Cadence plugins for Claude and ChatGPT | `integrations/` | Packages built. Directory submission waits for the site rewrite (D36). Until approved, say "connect by URL" |
| C10 | Complete exports in four formats (JSONL, JSON, CSV, BehaviorLog bundle) | Settings, Account and data (Ticket 418) | Live (D43). The Markdown summary and prepared prompts retired December 19 (P-110) |
| C11 | Public source | MIT license | Live. Brand assets excluded. Do not headline (see "Open source") |
| C12 | Free during the beta | No billing | True today |
| C13 | iPhone app | `docs/IOS_PLAN.md` | Not built; planning only. No claim |
| C14 | Mac App Store | `docs/ios-plan/` | Not evaluated. No claim |
| C15 | Chat: ask about the record and change it in plain words | D32 Phase 5 | Live on production web; on the Mac. Changes wait for a Yes. P-061 open |
| C16 | The advisor gives short advice counted from the person's own record | D32; advisor avatar | Live. Research claims only from reviewed advice cards |
| C17 | Routines: a Behavior with steps | Sub-behaviors, Ticket 349; Ticket 391 | Live on web and Mac since December 1 |
| C18 | Periods: label days that something affected | D35, Tickets 367–374 | Live on web November 26; Mac in progress |
| C19 | Planning length from tracked time | D34, Ticket 366 | Live on web; Mac check with the next release |
| C20 | Behaviors that happen alongside other things | D33, Tickets 356–365 | Built. Production serves contract 1.9.0 and returns the `alongside` field (December 19), which happens only with `CADENCE_ALONGSIDE` on, so the flag reads as on in production; the homepage uses the C20 copy (Ticket 246), confirmed by the owner on December 21, 2026. Beta launch feature (D41.9): copy drafted in "Beta features: draft copy"; publish when the flag is on in production |
| C21 | A Cadence day view inside Claude and ChatGPT | MCP Apps, D36 and D38 | Built; flag off in production; acceptance in progress. Beta launch feature (D41.9): copy drafted; publish when the flag is on and the hosts named in the copy have passed acceptance |
| C22 | Sign in with email or Apple | D31 | Live: the production sign-in page shows Google, Apple and email (December 19) |

## Beta features: draft copy

The owner plans both features for the beta launch (D41.9). This copy is ready for the
site rewrite and the listings, and goes live with the feature: until its flag is on in
production, it stays out of every public surface. Illustrations in the marketing
register, to be tightened in Ticket 246.

### Alongside Behaviors (C20)

- Headline: "Some of the day can happen at once."
- Body: "A red-light session takes ten minutes and leaves your hands free. Mark a Behavior
  as alongside, and Cadence plans it during something else at the same place, instead of
  giving it a slot of its own. Where you haven't said, Cadence makes a guess and labels it
  as one."
- Limit, only where planning is described: alongside items never overlap travel or
  something happening elsewhere.
- Keep the terms: "alongside", Behavior, Occurrence. Not "multitasking", not "stacking".

### Your day inside Claude and ChatGPT (C21)

- Headline: "Today, inside the conversation."
- Body: "Ask Claude or ChatGPT about your day and Cadence shows the day itself: each
  Occurrence, with Completed, Not Completed and a note. A click records the decision, the
  same as in Cadence."
- Limit: name only the clients that passed acceptance at publish time (Ticket 378); say
  "in supported AI clients" in short listings.
- Lead the directory listings with it once live: it is the clearest picture of claim 3.

## Next work

In order. Each needs its own ticket and owner go-ahead.

1. Persona and audience research. Done as desk research (Ticket 328); audience decided
   (D41). Interviews run in parallel with item 2.
2. Marketing site rewrite from this file, with the other public surfaces
   (Ticket 246 already owns the pre-launch pass over open messaging entries). Time
   sensitive: Ticket 245 must be submitted before February 1, 2027, after this ships.
3. Directory listings (official MCP Registry and Glama first) right after item 2, using
   the rewritten copy. App Store and Mac App Store copy drafted and held until the apps
   ship.
4. Research on newsletters, creators, podcasts and press, then visual identity for the
   rollout.
5. Social content system and inbound channels, ready for the iPhone app.

Named contact lists and the price figure never enter this public repository.
