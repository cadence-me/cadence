# MCP Apps on Claude web and ChatGPT web: first real-host run — November 28, 2026

Tickets 375 and 378. One manual run by an agent in the Cadence QA Chrome profile, on the
owner's Claude and ChatGPT accounts, in new `[Cadence QA]` chats only. The server was a
disposable local stack with `CADENCE_MCP_APPS=true` behind a `cloudflared` tunnel
(`docs/qa/2026-11-28-mcp-apps-gemini-tunnel.md`). The Cadence account was a local
test-login user with three daily Behaviors. Production was not touched, except the last
section.

Each step was checked against Cadence's own activity record on the local stack.

## Results

| Check | Claude web | ChatGPT web |
|---|---|---|
| Add the server as a custom connector | Pass. Claude detected OAuth and its published client identity. Consent named it "Claude", verified. | Pass, through Plugins → Add → "Add custom MCP server". Consent named it "ChatGPT", verified. |
| Tools listed | 31, with `show_day` under "Interactive tools" | Not read from the page |
| `show_day` from a chat prompt | Called, `success` | Called, `success`, without selecting the plugin in the composer |
| Approval prompt before `show_day` | None | None |
| View resource read | `read_view_resource`, `success` | `read_view_resource`, `success` |
| Day view rendered | Yes, in a `claudemcpcontent.com` frame, with an "Unverified" label on the card | Yes, in an `oaiusercontent.com` frame |
| Status change from the view | `set_occurrence_status` `success`; the view re-read the day | `set_occurrence_status` `success`; the view re-read the day |
| Approval prompt on a view write | None | None |
| Note saved from the view | `update_occurrence_note` `success` | Not run |
| Write after the grant lost its write scopes | `denied`, `insufficient_scope` (HTTP 403). The view re-read the day and switched to read-only with "Reconnect to allow changes". Claude opened no sign-in prompt. | `denied`, `insufficient_scope` (HTTP 403). ChatGPT ran discovery again and opened its "Continue to Cadence QA tunnel" sign-in dialog. The view kept its buttons and showed no notice. |

The model's text reply does not know the view rendered. Claude's reply said the connector
"sent the day back as raw data rather than its interactive view", under a rendered view.

## Answers to Ticket 375's three host questions

1. **Approval prompts on view-initiated writes:** neither host asked, under each account's
   current permission settings. ChatGPT's default was "Allow low-risk tools". Other
   settings were not tried.
2. **The 403 step-up on a view call:** Claude returns the error to the view and does
   nothing else. ChatGPT starts re-authorization itself. The scope loss was made by
   narrowing the grant in the disposable database, not by a real revoke.
3. **View caching:** not measured. Each host read the view resource once in its one chat.

## Not tested

Claude Desktop, Claude mobile, VS Code Copilot. A parent-slot write and a conflict on a
real host. A second chat or a second day. ChatGPT's view after re-authorization. The run
was not through `scripts/acceptance/web-client.mjs`, so it left no run ledger; Ticket 378's
harness work is still open.

## Cleanup

- The temporary "Cadence QA tunnel" connector was removed from Claude and the app deleted
  from ChatGPT. Each account's "Cadence QA" entry was confirmed still present.
- The ChatGPT test chat was archived from its own header menu. The Claude test chat was
  kept, as the privacy rule requires.
- The stack and the tunnel were stopped.
- **Privacy slip:** one screenshot of Claude's page included the sidebar with chat titles.
  It was deleted at once and later captures took only the app frame. No title was written
  to the repository or a run folder.

## Production: the claude.ai "Cadence QA" connector

Claude showed the connector as connected while Cadence had no active grant for it. The
agent disconnected it, connected it again and allowed consent as test account A. The
`mcp-clients` and `mcp-web` preflight then reported no owner steps.

## Later the same day: Claude Desktop, VS Code and Gemini

Same local stack and tunnel, a new test-login user with the same three Behaviors.

| Host | Result |
|---|---|
| Claude Desktop 7.37095.0 (macOS), chat mode | The tunnel connector added on the web appeared in the app. Two new chats each called `show_day` (`success`, no approval prompt). **Neither rendered the view**: the app showed a collapsed "Used Cadence QA tunnel: Show day" tool block and Cadence recorded no `read_view_resource`. Claude web rendered the view for the same account earlier that day. Driven with macOS UI scripting; the app refused a debugging port. |
| VS Code 1.148.0 | Installed for this run, isolated profile, server set in `.vscode/mcp.json`. The server stays at "Starting": VS Code's agent host reports "Not authenticated" until GitHub Copilot is signed in. Cadence saw one unauthenticated `POST /mcp` (401) and no discovery or registration. Blocked on the owner's GitHub sign-in. |
| Gemini against production | Pass for sign-in: with PR #442 deployed, Gemini reached consent (as "Google", unverified client), exchanged the token and listed 30 tools. Chat checks did not run: the free test account hit Gemini's usage limit ("Resets 5:37 AM") and answered every prompt as blank. |
| Claude mobile | Not run that night. Pass on the owner's iPhone the next afternoon; see "November 28, afternoon: Claude on iPhone". |

By mistake the first Claude Desktop prompt went to a Code-mode session, which read test
account A's production data through the "Cadence QA" connector. It wrote nothing.

## November 28, morning: VS Code Copilot and Gemini chat checks

The tunnel and the local app had stopped overnight, so the stack was started again with a
new tunnel address and a new test-login user with the same three Behaviors. The owner had
signed VS Code in to GitHub Copilot.

| Check | VS Code 1.148.0, Copilot agent chat | Gemini web (consumer) |
|---|---|---|
| Connects and signs in | Yes. VS Code identifies itself with a client metadata document (`https://vscode.dev/oauth/client-metadata.json`), sends `resource`, redirects to `http://127.0.0.1:33418/` and also asks for `offline_access`. Consent names it "Visual Studio Code", unverified client | Yes (consent as "Google", 31 tools on the flag-on stack) |
| Calls `show_day` | Yes, no approval prompt seen | Yes, only when the app is picked with `@Cadence`; a plain prompt answered "tool is not available in this session" |
| Renders the day view | **Yes.** Cadence recorded `read_view_resource` | No. Text table only; no view resource read |
| Status change from the view | Passed: `set_occurrence_status` `success`, then the view called `show_day` again. No approval prompt | Not applicable |
| Model context from the view | VS Code attached "Stretch: Completed (set by the person in the Cadence day view)" to the chat input as a chip for the next message | Not applicable |
| Status change asked in chat | Not run | Gemini showed "Let Gemini use Set Occurrence status?" with "Don't allow", "Allow once" and "Always allow". After "Allow once", Cadence recorded `set_occurrence_status` `success` |
| Write the grant no longer allows | Cadence recorded `denied`, `insufficient_scope`. Every button in the view became disabled. The view showed no "Reconnect to allow changes" notice and VS Code opened no sign-in prompt within a minute. Not verified: whether the call was still pending or the view had turned read-only | Not run |

Notes on VS Code:

- VS Code starts an MCP server only after the first chat message of a session ("Cannot
  start an MCP server before the session runtime has been created").
- The sign-in listener on port 33418 runs only when "Open" is chosen in VS Code's
  "open the external website" dialog. "Copy" closes it, and the redirect is then refused.
  "Open" also opened the authorize page in the Mac's default browser.

Notes on Gemini:

- The free test account (A) answered every prompt with "your message came through blank",
  also after its usage limit had reset and with three ways of entering the text. The cause
  is not known. The chat checks ran on the owner's main Gemini account, which the owner had
  signed in to the QA Chrome profile for this, connected to the Cadence test-login user.
- Privacy slip: one page read on that account used a selector that also matched the chat
  list, so chat titles reached the agent's tool output. Nothing from it was saved or
  written here. Later reads took only the test chat's own turns.
- The temporary "Cadence" custom app in that account is disconnected, not deleted.

Still not run: a second look at Claude Desktop.

## November 28, afternoon: Claude on iPhone

The owner ran this on their own phone, in the Claude app, against the tunnel connector and
the local stack with the flag on. Cadence's activity records confirm each step. The owner's
first try that morning got a 502 because the quick tunnel had stopped.

| Check | Result |
|---|---|
| "Show my Cadence day for today" | Pass. Claude rendered the day view in the chat. Cadence recorded `show_day` `success` and `read_view_resource` `success` |
| Status change from the view | Pass. Tapping Completed showed the active state with no approval prompt. Cadence recorded `set_occurrence_status` `success`, then `show_day` |
| Note saved from the view | Pass. Cadence recorded `update_occurrence_note` `success`, then `show_day` |

Finding from the owner, on the note flow: after "Save note" the editor closes and the note
shows as plain text under the row. Nothing says the note was saved, and nothing says that
the Note button opens it again for editing. Not fixed here; it needs a design change in
`packages/mcp-views/src/DayView.tsx`.
