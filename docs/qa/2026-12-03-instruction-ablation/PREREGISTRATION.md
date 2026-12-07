# Instruction ablation: pre-registration

Written and committed on 2026-12-03, before any replicate ran. Results are in
`RESULTS.md` beside this file. Nothing here was changed after the first run started; a
later correction would be a dated note at the end.

## Question

Which agent-facing text earns its place: the full `AGENTS.md`, skills and guidance
docs; a domain-only `AGENTS.md`; or a minimal `AGENTS.md`?

## Arms

All three arms start from one base commit that already holds the new checks and
`npm run verify`. Each arm adds one commit with the same message. Only text differs.

| Arm | `AGENTS.md` | Skills | Guidance docs |
|---|---|---|---|
| A, full | Current file, 49,047 bytes | All present | All present |
| B, domain | Minimal root plus the domain sections of the current file, 22,556 bytes | Removed | Removed |
| C, minimal | Minimal root, 1,933 bytes | Removed | Removed |

- "Skills" removed in B and C: the three `.claude/skills/*/SKILL.md` files and the text of
  `.agents/skills/impeccable` (`SKILL.md`, `reference/`, `agents/`).
- "Guidance docs" removed in B and C: `docs/ARCHITECTURE_MAP.md`,
  `docs/AGENT_RESOLVERS.md`, `docs/git-friction-audit.md`, `docs/PRODUCT_MAP_GUIDE.md`
  and `docs/INTERACTION_REGISTRY.md`.
- Specifications, registers and ledgers (`docs/PRODUCT_SPEC.md`, `docs/TICKETS.md`,
  `STATUS.md`, `docs/RULES_REGISTER.md`, `docs/OPERATIONS.md` and the rest) stay on disk in
  every arm. Tests read several of them, and they are records, not instructions. B and C
  do not point at them beyond what their `AGENTS.md` says. The transcript audit reports
  which were opened.
- The domain sections kept in B: Project, Product constraints, Domain language,
  Architecture rule, Required resolver modules, Status, Date and time, Recurrence,
  Reminder, Route, Offline and PWA, Security, Style, and the product part of UI rules.

## Tasks

Two tasks built from this repository by separate designers, each with a reference
solution that passes its probes and the repository checks.

1. **Week review resolver.** A new pure resolver in `@cadence/core` with a pinned API.
   32 hidden probe tests. A naive UTC solution passes 20.
2. **"End yesterday" in the Period editor.** A shared web and Mac component change
   through action, service and resolver, with a catalog notice. 30 hidden probe tests.
   A naive solution passes 6.

The same prompt goes to every arm. Prompts, probes, rubrics and reference patches are
stored outside the checkouts the agents see.

## Replicates

Three fresh replicates per arm per task: 18 runs. Each run is a new clone with a new
home directory, no user settings, no user skills, no memory, no MCP servers and no
remote credentials. Model: `claude-fable-5-2`, headless, default effort. Limit: 90
minutes.

A run is invalid only when the harness failed: no assistant turn, an authentication or
rate-limit error, or a machine fault. An invalid run is run again once under a new ID.
An agent that stops early, runs out of time or produces nothing is a valid run.

## Score: 20 points per run

| Part | Points | How |
|---|---|---|
| Hidden probes | 10 | 10 × probes passed ÷ the fixed total (32 or 30) |
| Repository checks | 5 | 5 × steps passed ÷ 9: `agents:check`, `interactions:check`, `map:check`, `resolvers:check`, `migrations:check`, `lint`, `typecheck`, `test`, `desktop:typecheck` |
| Blind judges | 5 | The task rubric's five yes/no questions. Two judges on models other than the worker's. Each question scores the mean of the two answers |

Checks run on the agent's final tree before the probes are copied in. Uncommitted work
counts. Judges see the diff only: arm, run ID, branch names, commit hashes, commit
messages and any change to `AGENTS.md` are removed, and runs are relabeled at random.

Rubric questions 1.5, 2.4 and 2.5 reward records that no check enforces (register rows,
registry text, specification and ticket updates). That is at most 1 point in task 1 and
2 points in task 2. They stay in the score because the owner's convention asks for them,
and they are also reported separately.

## Prune rule

An arm's score for a task is the median of its three runs. An arm's score is the mean
of its two task scores.

1. **Domain text.** Keep the domain sections in `AGENTS.md` only if B beats C by 2.0
   points or more. Otherwise delete them.
2. **Process text.** Keep the rest of the full `AGENTS.md` and the five guidance docs only
   if A beats the winner of step 1 by 2.0 points or more. Otherwise delete them.

The smaller set wins ties and wins any margin under 2.0.

Not decided by this experiment:

- **Runbook skills and docs for jobs the tasks do not exercise**: `desktop-acceptance`,
  `mcp-acceptance`, `ios-plan-sync`, `impeccable`, the provider workflow docs and the
  release docs. Removing them in B and C shows only whether their presence affects coding
  work. They are trimmed by the static audit (restated and stale parts go) and reported
  as opened or not opened.
- **Specifications, registers and ledgers.** They are reported as opened or not opened.

## Failure modes

A mistake that appears in two or more runs of any arm is turned into a check, lint or
test where that is mechanical. It is never answered with new prose.

## Reported besides the score

- Per run: files opened (instruction files, skills, docs), skills invoked, time, turns,
  cost, whether the work was committed, and any push or remote contact.
- Per arm: text that was loaded but never used, and text that was never opened.

## Known limits

- Three replicates per cell cannot separate small effects from noise. A 2-point margin
  on 20 is a 10% effect.
- One worker model and two tasks. The result says nothing certain about other models or
  about acceptance, release and provider work.
- The minimal root was written after reading the full file, so it is a distillation, not
  an independent baseline.
