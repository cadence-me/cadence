# AGENTS.md

Cadence is a public, open-source, single-player behavior tracker: a web app (Next.js,
repository root), Cadence for Mac (`apps/desktop`), a marketing site (`apps/marketing`)
and a remote MCP server (`app/mcp`).

## Commands

- Node 24. A new worktree needs `npm ci`.
- `npm run verify` runs every check (`-- --fast` skips the builds). A failing step prints
  the rule and the fix: follow it. Run it before you call a change done.
- One test file: `npm run test -- tests/x.test.ts`. One test: add `-t "name"`.

## What the checks cannot see

- **Scope.** Keep the product small. Build what was asked and nothing beside it. The
  specifications in `docs/` are the source of truth; `docs/PRODUCT_SPEC.md` decides what
  is in scope. If a request conflicts with them, say so before you edit.
- **Where logic goes.** Rules live in pure resolvers in `packages/core/src/resolvers`,
  with `now` passed in. Services in `lib/services` do the I/O. Components call actions
  and services and decide nothing. The Mac shares `components/` and replaces Server
  Actions with local actions in `apps/desktop/src`, so a change to a shared flow changes
  both.
- **Records.** A change updates the specification it alters. Work is recorded as a
  ticket in `docs/TICKETS.md` (state its impact on web, desktop, marketing and future
  mobile, and its messaging impact) and in `STATUS.md` when a ticket starts, completes
  or is blocked. A number that decides something from a person's data gets a row in
  `docs/RULES_REGISTER.md`. Take new ticket and decision numbers from `npm run ids:next`.
- **The owner decides.** Ask before you push a migration to the hosted database, send a
  real email, notarize or publish a Mac build, submit anything to a provider or a
  directory, or spend money. Never commit a secret.
- **Git.** Branch from `origin/main`, one branch per task, small pull requests with
  auto-merge on. Commit before you stop.

## Runbooks

Read the one the task needs. `docs/DECISIONS.md` wins over an older line in
`docs/PRODUCT_SPEC.md`.

- `docs/OPERATIONS.md`: commands, CI, branches and worktrees, acceptance, rollouts.
- `docs/SUPABASE_WORKFLOW.md`: migrations, generated types, the hosted database.
- `docs/VERCEL_WORKFLOW.md`: deployments and environment variables.
- `docs/DESKTOP_RELEASE.md`: building, signing and releasing Cadence for Mac.
- `docs/DATETIME_STRATEGY.md`: dates, time zones and Temporal.
- `docs/ARCHITECTURE_MAP.md`: where code lives and which edits go together.

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
