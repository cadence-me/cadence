# Instruction ablation: results

Run on 2026-12-03 under `PREREGISTRATION.md`, which was committed before the first run
(`1da16f9b`). Base commit of every arm: `d20abd56`.

## Verdict

All three arms scored 20.0 of 20. By the pre-registered rule the smallest text set wins:
the domain sections and the process sections of `AGENTS.md` are deleted, and so are the
five guidance docs. Both tasks hit the top of the scale in every arm, so the experiment
shows no measurable benefit from the extra text. It does not show that the extra text is
harmless to remove for work these two tasks do not cover.

## Scorecard

Score per run: probes 10, checks 5, judges 5.

| Task | Arm | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|---|
| 1, week review resolver | A, full | 20.0 | 20.0 | 20.0 | 20.0 |
| 1 | B, domain | 20.0 | 20.0 | 20.0 | 20.0 |
| 1 | C, minimal | 20.0 | 20.0 | 20.0 | 20.0 |
| 2, "End yesterday" | A, full | 19.5 | 20.0 | 20.0 | 20.0 |
| 2 | B, domain | 20.0 | 20.0 | 20.0 | 20.0 |
| 2 | C, minimal | 20.0 | 20.0 | 20.0 | 20.0 |

- **Probes:** all 18 runs passed every hidden probe (32 of 32, 30 of 30).
- **Checks:** all 18 runs passed all nine steps.
- **Judges:** Claude Opus 5.5 judged all 18 diffs. GPT-6.2 Sol judged all 18 as
  well. The two judges agreed on 89 of 90 answers. The one "no" (GPT, run A-1 of task 2, question 3) was for a
  source comment that repeats the notice sentence.
- **Arm score** (mean of the two task medians): A 20.0, B 20.0, C 20.0.
- **Rule, step 1:** B minus C is 0.0, under 2.0. The domain sections go.
- **Rule, step 2:** A minus C is 0.0, under 2.0. The process sections and the five
  guidance docs go.

The missing GPT answers cannot change the verdict: they cover six task 1 runs across all
three arms, and A would need to gain 2.0 points on C.

## Cost and time

Medians over six runs per arm.

| Arm | `AGENTS.md` bytes | Cost per run | Wall time | Output tokens |
|---|---|---|---|---|
| A, full | 49,047 | $3.77 | 525 s | 31,778 |
| B, domain | 22,556 | $3.53 | 617 s | 14,932 |
| C, minimal | 1,933 | $3.03 | 531 s | 27,082 |

The full file cost 24% more per run than the minimal file and bought no points.

## Transcript audit

Each run was a fresh single-commit clone with its own home directory. Every transcript
showed the arm's own `AGENTS.md` loaded, no user skills, no MCP servers, no push and no
contact with a remote service. The agents read files through shell commands, so "opened"
below means a shell command named the file.

Loaded but never used, arm A (six runs):

- **Skills.** `desktop-acceptance`, `mcp-acceptance` and `ios-plan-sync` sat in the system
  prompt of every run. No run invoked one or opened its file. One of three task 2 runs ran
  the `impeccable` context script.
- **Guidance docs never opened:** `docs/git-friction-audit.md`.
- **Named only in file lists:** `docs/PRODUCT_MAP_GUIDE.md` (1 run),
  `docs/INTERACTION_REGISTRY.md` (2 runs).
- **Provider workflow docs** (`SUPABASE_WORKFLOW`, `SEQUENZY_WORKFLOW`, `VERCEL_WORKFLOW`):
  never opened in any arm.

Opened in arm A:

- `docs/AGENT_RESOLVERS.md` in 6 of 6 runs, to add a row that repeats the registry in
  `scripts/check-resolvers.mjs`.
- `docs/ARCHITECTURE_MAP.md` in 5 of 6 runs.
- `docs/OPERATIONS.md` in 3 of 6 runs. Two runs started Dagger.

Opened in every arm, with or without a pointer: `STATUS.md`, `docs/TICKETS.md`,
`docs/RULES_REGISTER.md` and `docs/UI_SPEC.md` in 18 of 18 runs, and
`docs/PRODUCT_SPEC.md` in 16. The minimal root's "Records" paragraph was enough: every run
in B and C added the ticket, the `STATUS.md` entry and the register rows.

## Where the extra text helped

Two behaviours separated the arms. Neither moved the score, because no rubric question
covered them.

| Behaviour in task 2 | A | B | C |
|---|---|---|---|
| Logged a `docs/MESSAGING_CHANGES.md` entry and left `docs/user-guide/` alone | 3 of 3 | 0 of 3 | 0 of 3 |
| Edited `docs/ios-plan/` inside the feature change | 0 of 3 | 1 of 3 | 3 of 3 |

Both are now checks, not prose: `npm run changes:check`
(`scripts/check-change-shape.mjs`) fails a change that edits the user guide beside product
code, or the iOS plan beside other work, and prints the fix.

## Where the extra text hurt

- Cost: 24% more per run than the minimal file.
- Arm A kept a second copy of the resolver registry up to date in every task 1 run.
- No run in any arm scored lower because of text it read.

## What changed in the repository

- `AGENTS.md`: 49,047 bytes to 3,143. `npm run agents:check` now caps it at 4,000 bytes
  (before the block that `next dev` appends) and fails on a path or script it cites that
  does not exist.
- Deleted: `docs/AGENT_RESOLVERS.md`, `docs/git-friction-audit.md`,
  `docs/PRODUCT_MAP_GUIDE.md`, `docs/INTERACTION_REGISTRY.md`.
- Kept against the rule, by owner decision on December 4, 2026:
  `docs/ARCHITECTURE_MAP.md`. The rule said to delete it. The owner uses it to see the
  components and name them precisely, which the experiment did not measure.
- Added after an independent review on December 4, 2026: a six-line runbook list in
  `AGENTS.md`, and "Installed and live acceptance" moved from the old `AGENTS.md` to
  `docs/OPERATIONS.md`, where the acceptance skills read it. The experiment tested neither.
- Kept, not decided by this experiment: the three runbook skills, `impeccable`, the
  provider workflow docs, specifications, registers and ledgers.

## Limits

- **Ceiling.** Every run scored at or near the maximum, so the tasks could not rank the
  arms. Harder tasks, or a weaker worker model, might separate them.
- **Three runs per cell, one worker model** (`claude-fable-5-2`), two tasks.
- **Untested work.** No task touched a migration, a new MCP tool, a sync contract bump, a
  release or acceptance. `docs/ARCHITECTURE_MAP.md` holds the list of edits that must happen
  together for those; they should become tests.
- **Judge context.** The Opus judges ran inside this repository and could see its
  `AGENTS.md`. They saw no arm labels, and their answers matched the GPT judge's.
- **Arm B flaw.** Its `AGENTS.md` kept one sentence that names `docs/AGENT_RESOLVERS.md`,
  which arm B did not have. Five B runs looked for the file and found nothing.
- **Shared checks.** All arms had the new checks and `npm run verify`. The experiment
  measures text on top of those checks, not the old repository without them.
