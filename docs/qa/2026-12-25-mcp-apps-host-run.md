# MCP Apps: the four views in Claude web and ChatGPT web — December 25, 2026

Tickets 378 and 380. First pass, by an agent, on a disposable local stack with
`CADENCE_MCP_APPS=true` behind a `cloudflared` quick tunnel. The account was a test-login
user with invented data. Production, the hosted database and every listing form were not
touched. The Vercel Preview run is still to do.

## Result

The day, Needs decision, Behavior preview and adherence views render and work in Claude web
and ChatGPT web. All five listing prompts call the right tool in both. Each write below was
checked against Cadence's activity records.

| Case | Claude web | ChatGPT web |
|---|---|---|
| Five listing prompts | Right tool, view drawn | Right tool, view drawn |
| Day: mark an item, mark a routine from its own row | Pass | Pass |
| Day: item note, day note | Pass | Pass |
| Day: Move, Undo move | Pass. The panel names the planned time | Pass |
| Day: add an opportunity, remove it | Pass | Pass |
| Needs decision: decide one item | Pass. The count drops by one | Pass |
| Behavior preview: change the time, Update preview, Create Behavior | Pass. One Behavior made | Pass. One `create_behavior` |
| Adherence: 30 days | Pass | Pass, also in dark theme |
| Conflict | "Not changed. This changed somewhere else. Check it and try again." No write | Same |
| Denied host approval | Not run: no approval prompt appeared | Not run: no approval prompt appeared |
| Grant revoked, then a click | "Not changed. Cadence could not save that. Try again." after about 30 seconds | Same message, after 16 seconds. ChatGPT then opened its own reconnect dialog |
| Reconnect with read permission only | The old click was not sent again. The next click was `denied`, and the view changed to "Reconnect to allow changes" with no controls | Same |

## Fonts (the check D44 waits for)

A `data:` font was loaded from inside each view's frame.

| Host | Result |
|---|---|
| Claude web | Allowed. The frame's policy lists `data:` in `font-src` |
| ChatGPT web | Blocked. The frame's policy is `font-src 'self'` |

An inlined IBM Plex Sans would show in Claude and fall back in ChatGPT. Whether that is worth
the bytes is the owner's decision. The views still carry no font.

## Listing captures (Ticket 380)

Five Claude web captures are in `.local/listing-captures/host/claude-web/`, 1468px wide, with
invented data only. An agent looked at each one; the owner has not. The frame's selector is
`iframe[title="<connector name> embed"]`.

The capture script cut a tall view at the edge of Claude's message list and showed the reply
box over it. It now makes the page taller and hides what covers the frame while it takes the
image, then puts both back. It stops with `view-covered`, `view-clipped` or `view-ambiguous`
when it cannot.

## Findings

1. After a revoked grant, the buttons stay disabled for 16 to 30 seconds with no message.
   Where the time goes was not checked. Not fixed.
2. In ChatGPT the view's title touches the top edge of the frame. Not fixed.
3. For an item planned at 6:00 PM, Move offered 5:55 PM first. This is Timeline's own rule.
4. With two Cadence connectors in ChatGPT, a prompt that does not name one can pick the
   other. The prompt must name it.
5. Claude's Disconnect menu item left the connector shown as connected, and its grant stayed
   active in Cadence. Disconnecting in Cadence's Settings worked.

## Runner changes the sites need

- ChatGPT named its chat menu after the chat, so archiving stopped with `page-changed`. Fixed
  in `web-sites.mjs` with a stub test. The seven test chats are archived.
- Claude moved custom connectors to `claude.ai/plugins`, and ChatGPT's `+` menu no longer lists
  connectors. `mcp:accept:web` stops with `page-changed` or `connector-not-in-chat` there. Not
  fixed: this run used one-off scripts.

## Not run

- Claude on iPhone, ChatGPT Mobile, Claude Desktop and ChatGPT desktop: the owner has a
  checklist page for these.
- Gemini web and mobile: Google shows a new permission screen, which is the owner's to accept.
  The agent stopped there, and nothing was linked.
- VS Code Copilot: not run with the new views. It drew the November day view.
- An expired grant, as distinct from a revoked one.

## Privacy slips

- One read on ChatGPT matched the sidebar and put five project or section names in the agent's
  tool output. One picture of ChatGPT's `@` menu also showed file names. That picture is deleted.
- One read on Gemini, in test account A, put its chat titles in the tool output.
- Nothing from these is saved or written here.
