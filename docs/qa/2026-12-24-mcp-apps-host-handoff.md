# MCP Apps: owner's checklist for host acceptance and screenshots — December 24, 2026

Tickets 378 and 380, for the views of Tickets 389 and 434 to 437. The first pass ran on
December 25, 2026 (`2026-12-25-mcp-apps-host-run.md`); the Preview pass has not.
It turns nothing on in production and submits nothing.

## 1. Choose the server

| Route | State | Use |
|---|---|---|
| Local stack and `cloudflared` tunnel | Worked on November 28, 2026 with Claude, ChatGPT, VS Code and Gemini (`2026-11-28-mcp-apps-gemini-tunnel.md`) | First pass over every case. A defect costs nothing here. |
| Vercel Preview | Never tried with an AI client | The final pass. Ticket 378 ends on it. |

## 2. Prepare the Preview (owner)

A Preview had no Supabase, cron or MCP variables on November 29, 2026
(`docs/VERCEL_WORKFLOW.md`). Current dashboard values were not read.

1. From an up-to-date `main`, make the branch and push it. The marker is needed: a branch
   that changes no app path builds nothing.

   ```sh
   git switch -c preview/mcp-apps origin/main
   git commit --allow-empty -m "MCP Apps acceptance [vercel preview app]"
   git push -u origin preview/mcp-apps
   ```

   The branch's fixed address in Vercel is the origin for every step below, called
   `<origin>` here (`https://…vercel.app`, no path).
2. In Vercel, app project, set these for **Preview, that branch only**:
   - `CADENCE_MCP_APPS=true` and `CADENCE_MCP_ENABLED=true`
   - `CADENCE_OAUTH_ISSUER=<origin>`. Without it the server names
     `https://app.cadence-me.com` as the issuer, and sign-in goes to production.
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
     `SUPABASE_SERVICE_ROLE_KEY` and `CADENCE_INTEGRATION_JWT_SIGNING_KEY`, all for one
     Supabase project. **Your decision:** the hosted project means the test accounts write to
     the production database, as earlier production acceptance did.
   - Do not touch the Production scope.
3. In Supabase Auth, add `<origin>/auth/callback` as a redirect URL. No wildcard.
4. An AI client must reach `/mcp`, `/oauth/*` and `/.well-known/*` with no Vercel login. If
   deployment protection covers the Preview, allow public access to it for the run.
5. Click Redeploy in Vercel: variables apply to new deployments only.
6. Check from a signed-out terminal:
   - `curl -s <origin>/.well-known/oauth-authorization-server` names `<origin>` as `issuer`.
   - `curl -s -o /dev/null -w '%{http_code}' -X POST <origin>/mcp` prints `401`, with no
     Vercel login page.
7. Confirm production is unchanged: a client connected to `https://app.cadence-me.com/mcp`
   lists no `show_day`.

## 3. Seed test accounts A and B

Use the web app, with invented data only:

- Today: **Strength** at an exact time later today, a routine with three steps, one more item.
- Two earlier days, each with an Unresolved item.
- A Period that overlaps the last 7 days, and items in it marked both ways.
- A running opportunity, **Review errand**. A day note may stay empty.

## 4. Run each host (Ticket 378)

Hosts: Claude web, Claude Desktop, Claude mobile, ChatGPT web, ChatGPT desktop, ChatGPT
Mobile, VS Code Copilot, Gemini web, Gemini Mobile. Add the custom server `<origin>/mcp`,
start a new chat, and start every prompt with `[Cadence QA]`.

| # | Do | Pass when |
|---|---|---|
| 1 | Send the five prompts in `mcp-directory-submission.md`, "Screenshot prompts" | The client calls the tool in the prompt's row and draws the view. If it draws none, the reply still holds the data as text. |
| 2 | Day view: mark an item, mark the routine's own row, save a note | Each saves once and the view reads again |
| 3 | Day view: edit the day note, Move Strength, Undo move, add Review errand, remove it | As V9 and V10. The row and the Move panel both name the planned time |
| 4 | Needs decision: decide one item | As V6 |
| 5 | Behavior preview: change the time, Update preview, Create Behavior | As V7. Nothing is saved before the last click. Archive the Behavior |
| 6 | Adherence: click 30 days | As V8 |
| 7 | Conflict: mark an item on the web, then mark it differently in the open view | "Not changed. This changed somewhere else…". Nothing is sent again by itself |
| 8 | Denied approval, where the client asks before a write | Nothing is saved, and the view says so |
| 9 | Connect with read permission only | "Reconnect to allow changes", and no write control |
| 10 | Revoke the grant in Settings > Connected apps, click in the open view, then reconnect | The write fails, and reconnecting does not send it again |

V6 to V10 are in `mcp-directory-submission.md`, "Reviewer test cases for the views".

Look at these as well, and write down the answer for each host:

- Does Claude Desktop draw a view now? In November it called the tool and drew nothing.
- Does Gemini draw a view? In November it showed text only.
- Does the client scroll or cut a tall view on a phone? Is a light and a dark theme right?
- Does the client's policy allow an inline `data:` font? D44 waits for this before IBM Plex
  Sans is inlined. The views carry no font, so this needs the client's `font-src` value from
  the frame's response headers.

**Records.** Check each write against Settings > Connected apps. If the Preview uses the
hosted Supabase project, `npm run mcp:watch -- --target production --confirm-production
--account A --since 30m` reads the same activity rows. This was read from the code, not run
against a Preview. Keep tool names, outcomes and counts in `.intent/acceptance/<run-id>/`,
never note text or chat titles. Record host, client version and connection method.

## 5. Capture screenshots (Ticket 380)

1. Open each prompt's view in Claude web, in the Cadence QA Chrome profile. Click Move on
   Strength for the `move` shot. Use the dark theme for `adherence`.
2. In Claude web the selector is `iframe[title="<connector name> embed"]`.
3. For each of `today`, `move`, `needs-decision`, `behavior-preview` and `adherence`:

   ```sh
   node scripts/acceptance/listing-capture.mjs host --client claude-web --shot <id> --selector '<iframe>'
   ```

   On a Retina screen this is sharp and usually wide enough. If it stops with
   `too-narrow`, widen the window first; `--scale 2` also works, but enlarges the text
   and makes it soft.

4. Look at the five images in `.local/listing-captures/host/claude-web/`. Each is 1000px or
   wider, shows the view alone and holds invented data only.
5. If a prompt did not call its tool, change it in `LISTING_SHOTS` and in the submission
   file together. A test compares them.

Do not upload them. Listing waits for Ticket 246 and your instruction.

## 6. Clean up

1. Remove the custom server from each client, and revoke its grants in Settings.
2. Archive the test Behaviors.
3. Remove the Preview variables, the Supabase redirect URL and any protection exception.
4. Delete the `preview/mcp-apps` branch.
