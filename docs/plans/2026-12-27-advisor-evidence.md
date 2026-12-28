# Advisor evidence implementation plan

**Execution** — Draft for owner review, Ticket 440. Implement in order after review. Each numbered task is a proposed small PR with its regression tests. No changes to live accounts in this plan.

**Goal** — Make the advisor explain and recommend only what a person's history supports, including when the best response is silence.

**Source of truth** — The owner's eight audit findings and requested overhaul, `docs/PRODUCT_SPEC.md`, `docs/DECISIONS.md` (D33, D45, D46), `docs/DATETIME_STRATEGY.md` and `docs/RULES_REGISTER.md`. The choices below are proposals. They change D33's daily pairing rule, SIG-15 and PROP-01/09 and narrow the weekdays covered by D46. Record the approved changes before changing behavior.

**Architecture** — Pure core resolvers decide eligibility from dated observations. Services read history and reconcile pending suggestions. The model and UI may explain an eligible suggestion but cannot supply a time, causal claim or missing evidence.

**Tech stack** — Node 24, TypeScript, Temporal, Supabase, Vitest and shared Cadence core.

## End states for review

| History | Expected result |
| --- | --- |
| Morning helmet and bedtime eye care completed on 24 of 28 dates | No reason to move either one, today or permanently. No claim about order or overlap. |
| Both completed once and missed together 27 times | No pairing or association tip. |
| 25 starts at 10:15, three isolated starts at 11:15 | No schedule question. |
| Eight weekend starts at 11:15, 20 weekday starts at 10:15 | Offer Saturday and Sunday only. |
| Timer starts at 10:15, finishes at 11:15 | Keep 10:15. Finish-only data also yields no new start. |
| Three earlier and three later moves with no consistent weekday | No direction wins. |
| One confirmed finish and four early taps | No start proposal or claim of five confirmed finishes. |
| Two activities appear on the same dates | No advice to put one immediately after the other. |

A valid weekend card could read “Move Reading to 11:15 AM on Saturdays and Sundays? Currently scheduled at 10:15 AM.” The supporting sentence could read “You started the timer around 11:15 AM on 8 of the last 8 scheduled weekend days.” Keep the effective date and existing trial, permanent and decline actions. Never invent a count for a sample that is missing data.

## 1. Stop unsafe inferences at the point of recommendation

**Outcome** — Block the known failure paths first. Keep explicit user requests, manual edits, duration suggestions, active trials and ordinary reminders working.

**Files** — `packages/core/src/resolvers/alongside-pairing.resolver.ts`, `lib/services/alongside-pairing.service.ts`, `lib/services/brief-moves.service.ts`, `lib/services/behavior-change-proposals.service.ts`, `lib/services/advisor-tips-job.service.ts`, `packages/core/src/data/advice-library.json`.

- Remove same-day history as a reason to initiate, rank or retain today's moves. Require a live conflict or crowded hour for proactive pairing. Pick the nearest compatible feasible host, preserving travel, location, calendar, duration and opt-out checks. A direct Chat request can still seek a pairing.
- Retire the sequence advice and early-tap/finish-based set-time cards. Suppress unsupported automatic time offers until their evidence qualifies under tasks 2–3. Keep D46's accepted-pairing path, restricted to supported weekdays. No generic move fallback for accepted Brief pairings.
- Apply the same eligibility check on creation, display and acceptance. Expire unsupported pending questions and withdraw stale Brief lines without recording a decline. Preserve already applied changes, idempotent retries, trial check-ins and undo. On failed reads, withhold and retry without expiring records.

**Verify** — `npm run test -- tests/alongside-pairing.resolver.test.ts tests/alongside-pairing.brief.test.ts tests/behavior-change-proposals.service.test.ts tests/advisor-tips-job.service.test.ts tests/advice-library.test.ts`. Prove the first and last examples fail before the patch, then pass. Include a 9 PM candidate inside the Brief cutoff, a valid nearby conflict resolution, cached and already-open cards, and a stale accept with zero schedule writes.

## 2. Separate what the person did from what they logged

**Outcome** — One record per behavior, original set time and local date, with provenance. Preserve distinctions through every reader.

**Files** — Create `packages/core/src/resolvers/schedule-evidence.resolver.ts` and `tests/schedule-evidence.resolver.test.ts`. Update `lib/db/coach-signals.repo.ts`, `lib/services/advisor-tips-job.service.ts`, `packages/core/src/resolvers/coach-signals.resolver.ts`, `packages/core/src/resolvers/coach-signals-v2.resolver.ts` and `packages/core/src/services/behavior-change-proposal.ts`.

- Define `resolveScheduleEvidence({today, items, moves, sessions})` returning dated observations with original local time, weekday, manual target or timer start, source, and exclusion reason. Reuse stopped sessions from `occurrence_time_sessions`. Count only the first valid start of a completed occurrence. A resume is not a second start.
- Keep intentional manual reschedules separate from measured starts. Resolve undo chains to the surviving placement. Ignore superseded, reverted-to-plan, automated and advisor-originated moves as evidence of preference. Exclude moved occurrences from timer inference. Accepted pairings qualify only via D46.
- A finish, tap, reminder response, connector write or estimated duration cannot establish a start. Never subtract an estimated duration from a finish. Keep finish and marking facts available for accurately labelled observations. Missing, ambiguous, future or cross-date observations cannot vote for a time. Use the recorded local zone and calendar date.

**Verify** — `npm run test -- tests/schedule-evidence.resolver.test.ts tests/completion-time-shift.test.ts tests/coach-signals-job.service.test.ts`. Cover one-hour durations, finish-only, mixed marks, multiple sessions, corrections, undo, automatic moves, midnight, daylight saving transitions and missing history. Assert exact source, date and deduplication.

## 3. Require support for each weekday changed

**Outcome** — Both the nightly job and the one-tap tip path select the same eligible weekdays, target and reason.

**Files** — `packages/core/src/resolvers/schedule-evidence.resolver.ts`, `packages/core/src/services/behavior-change-proposal.ts`, `packages/core/src/resolvers/alongside-schedule-pairing.resolver.ts`, `packages/core/src/resolvers/coach-signals.resolver.ts`, `packages/core/src/resolvers/coach-signals-v2.resolver.ts`, `lib/services/behavior-change-proposals.service.ts`, `lib/db/alongside-schedule-pairing.repo.ts`.

- Proposed conservative default for manual moves and timer starts — evaluate each weekday independently over the last 28 completed local dates. Require at least three distinct supporting dates and at least two-thirds of scheduled dates for that weekday and original time. Include unchanged days in the denominator. Unknown days supply no support and are never described as failures. Withhold when history is incomplete. This intentionally reduces suggestions for sparse histories.
- Keep the existing minimum 30-minute change, median rounded to 15 minutes and 60-minute maximum deviation. Count dates supporting the same direction and target only. Abstain on ties, conflicting sources or dispersed targets. Combine weekdays only if they independently qualify for the same change and explanation. Preserve untouched days and existing collision, count, cooldown and opt-out guards.
- D46 retains four distinct accepted dates in 28 including today for the same pair, roles and local time. Additionally require the same per-weekday support above before including a weekday. Four scattered acceptances alone no longer move a whole week. Keep the exact accepted time for pairings.
- Recompute the exact weekday set and target for pending offers. If either changes, retire the old question. Never silently revise the change behind an existing Yes.

**Verify** — `npm run test -- tests/behavior-change-proposal.test.ts tests/behavior-change-proposals.service.test.ts tests/alongside-schedule-pairing.resolver.test.ts tests/alongside-schedule-pairing.service.test.ts tests/coach-signals.resolver.test.ts`. Assert the complete weekday sets in the table, three of four versus two of four, two consistent weekdays with opposite directions, four scattered pairings, and four matching Mondays. Check both trial and permanent schedule diffs.

## 4. Align the explanation with the evidence everywhere

**Outcome** — A supported claim has the same meaning in a tip, proposal, Daily Brief and Chat.

**Files** — `packages/core/src/resolvers/coach-signals-v2.resolver.ts`, `packages/core/src/resolvers/chat-starters.resolver.ts`, `packages/core/src/data/chat-starters.json`, `packages/core/src/data/advice-library.json`, `packages/core/src/services/advice-library.ts`, `lib/services/advisor-tips-request.ts`, `lib/services/advisor-tips-writer.ts`, `lib/ui/advisor.ts`, `components/advisor/AdvisorParts.tsx`.

- Stop emitting the old “together” and “only with” inferences. Shared misses add no positive evidence. If asked in Chat, report same-date counts with an explicit denominator and no inferred timing, causality or sequence. Retire misleading starters. Version affected signals and ignore legacy cached claims on read.
- Derive factual wording from the selected evidence, including current time, proposed time, dates covered, supporting count and source. Distinguish “started the timer”, “moved”, “marked complete”, “finished” and “chose to pair”. Bind each tip to its exact proposal. Use deterministic fallback when a model adds unsupported claims. Keep compact and expanded views consistent.
- Preserve accurate assumptions about location and simultaneous activity. No new model calls or new data collection.

**Verify** — `npm run test -- tests/coach-signals-v2.resolver.test.ts tests/chat-starters.resolver.test.ts tests/advisor-tips-writer.test.ts tests/advisor-ui.dom.test.tsx tests/brief-move-lines.dom.test.tsx`. Assert no association from 27 shared misses, no sequence claims, no mixed-tap finish counts, and matching source, time and weekdays across all views.

## 5. Make the audit permanent and verify release behavior

**Files** — `lib/services/advisor-eval/brief-fixtures.ts`, `lib/services/advisor-eval/coach-pairing-fixtures.ts`, `tests/advisor-brief-eval.test.ts`, `tests/advisor-coach-eval.test.ts`, `docs/DECISIONS.md`, `docs/RULES_REGISTER.md`, `docs/DATETIME_STRATEGY.md`, `docs/UI_SPEC.md`, `docs/TICKETS.md`, `STATUS.md`.

- Add the eight synthetic histories and positive controls to offline evaluations. Assert absence of unsupported offers, presence of justified ones, exact proposed changes, copy and no writes before consent. Include a regression where accepting Cadence's own suggestion cannot create a new manual preference signal.
- Run `npm run ids:next` per implementation branch. Update governing records in the PR introducing each rule. Check stored evidence schemas and existing rows before changing payloads. Prefer backward-compatible reads. Any needed hosted migration requires separate owner approval.
- Run `npm run test -- tests/advisor-brief-eval.test.ts tests/advisor-coach-eval.test.ts` and `npm run verify` on the integrated changes. Require zero unsupported recommendations in the fixtures, successful positive controls, and passing applicable web and desktop checks. Review the original morning/bedtime scenario on synthetic data. No account writes, paid evaluations or hosted changes as part of this review.
