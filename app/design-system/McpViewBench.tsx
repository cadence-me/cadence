"use client";

import { useEffect, useRef, useState } from "react";

import { ADHERENCE_VIEW_HTML } from "@/lib/mcp/apps/adherence-view-html";
import { BEHAVIOR_PREVIEW_VIEW_HTML } from "@/lib/mcp/apps/behavior-preview-view-html";
import { DAY_VIEW_HTML } from "@/lib/mcp/apps/day-view-html";
import { DAY_VIEW_V2_HTML } from "@/lib/mcp/apps/day-v2-view-html";
import { NEEDS_DECISION_VIEW_HTML } from "@/lib/mcp/apps/needs-decision-view-html";
import { FIXTURE_ADHERENCE, FIXTURE_DAYS, FIXTURE_NEEDS_DECISION, FIXTURE_PROPOSALS, type FixtureAdherenceId, type FixtureDayId, type FixtureNeedsDecisionId, type FixtureProposalId } from "@/packages/mcp-views/src/fixtures";
import { createMockHost, READ_ONLY_SCOPES, type MockHost, type MockHostLogEntry, type MockHostOptions } from "@/packages/mcp-views/src/mock-host";
import { createAdherenceServer, createDayServer, createDayV2Server, createNeedsDecisionServer, createPreviewServer, type MockServer } from "@/packages/mcp-views/src/mock-servers";

/**
 * Bench for the MCP Apps views (Tickets 377 and 434 to 437, D36, D44).
 * /design-system?preview=mcp-day-view|mcp-day-v1-view|mcp-needs-decision-view|mcp-behavior-preview-view|mcp-adherence-view&state=<state>&theme=light|dark&host=cadence|claude&layout=phone|desktop
 *
 * The frame holds a shipped bundle (lib/mcp/apps/*-view-html.ts), sandboxed with scripts
 * only, exactly as an AI client would run it. A mock host on this page answers the MCP
 * Apps protocol from fixtures and applies writes to them. Nothing is saved and nothing
 * leaves the page. The bench chrome is neutral on purpose; only the frame shows the view.
 */
type Host = Partial<Omit<MockHostOptions, "post" | "server">>;
type Scenario = Readonly<{ label: string; about: string; server: () => MockServer; host?: Host }>;
type BenchView = Readonly<{ title: string; frameTitle: string; html: string; states: Readonly<Record<string, Scenario>> }>;

const dayV1 = (id: FixtureDayId) => () => createDayServer(FIXTURE_DAYS[id]());
const dayV2 = (id: FixtureDayId, freeTimes?: readonly string[]) => () => createDayV2Server(FIXTURE_DAYS[id](), freeTimes);
const needsDecision = (id: FixtureNeedsDecisionId) => () => createNeedsDecisionServer(FIXTURE_NEEDS_DECISION[id]());
const proposal = (id: FixtureProposalId) => () => createPreviewServer(FIXTURE_PROPOSALS[id]());
const adherence = (id: FixtureAdherenceId) => () => createAdherenceServer(FIXTURE_ADHERENCE[id]());

const dayStates = (day: (id: FixtureDayId) => () => MockServer) => ({
  normal: { label: "Normal day", about: "Rows, a day note, a moved item, four earlier items in Needs decision, and a saved note with Edit note. Saving a note shows Note saved.", server: day("normal") },
  empty: { label: "Empty day", about: "No Occurrences and nothing in Needs decision.", server: day("empty") },
  "read-only": { label: "Read-only grant", about: "The grant lacks the write scope, so the reconnect line replaces the controls.", server: day("parent"), host: { scopes: READ_ONLY_SCOPES } },
  conflict: { label: "Conflict", about: "The first write finds the item changed somewhere else. The view reloads the day and asks again.", server: day("normal"), host: { writes: "conflict-once" } },
  "rate-limit": { label: "Rate limit", about: "The first write is refused for 8 seconds. Controls wait, then the same action goes through.", server: day("normal"), host: { writes: "rate-limit-once", retryAfterSeconds: 8 } },
  rejected: { label: "Rejected call", about: "The host rejects every write and passes no scopes at first, as an SDK-built host does on a step-up challenge. The reload shows a read-only grant.", server: day("normal"), host: { initialScopes: null, scopes: READ_ONLY_SCOPES, writes: "reject" } },
  "stalled-read-only": { label: "Stalled write → read-only", about: "The host never settles a write call (as VS Code Copilot did on a 403 step-up). After 15 seconds the view times out, re-reads the day, and switches to Reconnect to allow changes.", server: day("normal"), host: { initialScopes: null, scopes: READ_ONLY_SCOPES, writes: "stall" } },
  connector: { label: "Connector completion", about: "Hevy marked Gym Completed. The row says so, and the person can still change it.", server: day("connector") },
  parent: { label: "Parent slot", about: "A routine collapsed to its progress. Open it for the steps; mark the slot or one step.", server: day("parent") },
  opportunity: { label: "Opportunity rows", about: "Rows added from the person's opportunities, by each source.", server: day("opportunity") },
  alongside: { label: "Alongside variants", about: "The field is true, false, null and absent. Only the first row shows the label.", server: day("alongside") },
  hostile: { label: "Long and hostile text", about: "Markup, script and very long words in titles, notes and the day note. All of it shows as text.", server: day("hostile") },
  "many-earlier": { label: "More than 100 earlier", about: "The server reports 100 and says more exist.", server: day("manyEarlier") },
  loading: { label: "Loading", about: "The host has not sent a result yet.", server: day("normal"), host: { result: "never" } },
  unavailable: { label: "Unavailable", about: "The host cancelled the call.", server: day("normal"), host: { result: "cancelled" } },
}) satisfies Record<string, Scenario>;
const DAY_STATES = dayStates(dayV1);

/** v2 draws v1's rows, so it shows every v1 state, plus its own. */
const DAY_V2_STATES = {
  ...dayStates((id) => dayV2(id)),
  controls: { label: "Day note, Move, opportunities", about: "Edit the day note, open Move on Stretch or Strength for free times, undo the move, remove Water the plants, or add an opportunity from the footer.", server: dayV2("controls") },
  "no-free-time": { label: "No free time", about: "Move finds nothing free today. A moved item can still go back.", server: dayV2("controls", []) },
  "controls-read-only": { label: "Controls, read-only grant", about: "The day note shows without its button, and Move and the footer are gone.", server: dayV2("controls"), host: { scopes: READ_ONLY_SCOPES } },
  "controls-conflict": { label: "Controls, conflict", about: "The first write finds the item, the day note or the opportunity changed somewhere else.", server: dayV2("controls"), host: { writes: "conflict-once" } },
} satisfies Record<string, Scenario>;

const NEEDS_DECISION_STATES = {
  normal: { label: "Two earlier days", about: "Yesterday with a routine, and the day before with a saved note. The count drops as items are decided. A decided item stays so it can be changed.", server: needsDecision("normal") },
  empty: { label: "Nothing left", about: "No earlier item is Unresolved.", server: needsDecision("empty") },
  "all-decided": { label: "All decided today", about: "The count is zero. The items decided today stay listed.", server: needsDecision("allDecided") },
  "many-days": { label: "Twenty days", about: "Five days load at first. Load earlier days adds five more.", server: needsDecision("manyDays") },
  "over-100": { label: "More than 100", about: "The server counts to 100 and says more exist.", server: needsDecision("over100") },
  "read-only": { label: "Read-only grant", about: "The grant lacks the write scope, so the reconnect line replaces the controls.", server: needsDecision("normal"), host: { scopes: READ_ONLY_SCOPES } },
  conflict: { label: "Conflict", about: "The first write finds the item changed somewhere else. The view reloads and asks again.", server: needsDecision("normal"), host: { writes: "conflict-once" } },
  "rate-limit": { label: "Rate limit", about: "The first write is refused for 8 seconds. Controls wait, then the same action goes through.", server: needsDecision("normal"), host: { writes: "rate-limit-once", retryAfterSeconds: 8 } },
  hostile: { label: "Long and hostile text", about: "Markup, script and very long words in titles and notes. All of it shows as text.", server: needsDecision("hostile") },
  loading: { label: "Loading", about: "The host has not sent a result yet.", server: needsDecision("normal"), host: { result: "never" } },
  unavailable: { label: "Unavailable", about: "The host cancelled the call.", server: needsDecision("normal"), host: { result: "cancelled" } },
} satisfies Record<string, Scenario>;

const BEHAVIOR_PREVIEW_STATES = {
  normal: { label: "New routine", about: "A daily routine with three steps. Edit the title or time and press Update preview; Create Behavior then saves what is shown.", server: proposal("normal") },
  weekly: { label: "Weekly", about: "Weekdays, a time and the opportunity setting can be edited in place.", server: proposal("weekly") },
  "two-times": { label: "Two times", about: "The schedule has two times, so only the title and the opportunity setting can be edited here.", server: proposal("twoTimes") },
  update: { label: "Change", about: "An edit to a saved Behavior. The changed row shows what it was.", server: proposal("update") },
  unchanged: { label: "Nothing to save", about: "Cadence already holds the proposed details.", server: proposal("unchanged") },
  conflict: { label: "Conflict", about: "The Behavior changes somewhere else before Save changes. The view checks the edit again and asks again.", server: proposal("update"), host: { writes: "conflict-once" } },
  "read-only": { label: "Read-only grant", about: "The grant lacks cadence.behaviors.write, so the reconnect line replaces the controls.", server: proposal("weekly"), host: { scopes: READ_ONLY_SCOPES } },
  "rate-limit": { label: "Rate limit", about: "The first save is refused for 8 seconds.", server: proposal("normal"), host: { writes: "rate-limit-once", retryAfterSeconds: 8 } },
  hostile: { label: "Long and hostile text", about: "Markup, script and very long words. All of it shows as text.", server: proposal("hostile") },
  loading: { label: "Loading", about: "The host has not sent a result yet.", server: proposal("normal"), host: { result: "never" } },
  unavailable: { label: "Unavailable", about: "The host cancelled the call.", server: proposal("normal"), host: { result: "cancelled" } },
} satisfies Record<string, Scenario>;

const ADHERENCE_STATES = {
  normal: { label: "Last 7 days", about: "Four Behaviors, a Period split and added opportunities. 30 days reads the longer range.", server: adherence("normal") },
  custom: { label: "Named dates", about: "A range the person named, so neither range button is selected.", server: adherence("custom") },
  many: { label: "Twelve Behaviors", about: "Eight rows show until Show all. Two Periods overlap the range.", server: adherence("many") },
  empty: { label: "Nothing scheduled", about: "No scheduled Occurrence in the range.", server: adherence("empty") },
  "unresolved-only": { label: "Nothing resolved", about: "Six Unresolved items and no rate, so adherence shows a dash.", server: adherence("unresolvedOnly") },
  "read-only": { label: "Read-only grant", about: "The view needs read access only, so nothing changes.", server: adherence("normal"), host: { scopes: READ_ONLY_SCOPES } },
  hostile: { label: "Long and hostile text", about: "Markup, script and very long words in titles and a Period label. All of it shows as text.", server: adherence("hostile") },
  loading: { label: "Loading", about: "The host has not sent a result yet.", server: adherence("normal"), host: { result: "never" } },
  unavailable: { label: "Unavailable", about: "The host cancelled the call.", server: adherence("normal"), host: { result: "cancelled" } },
} satisfies Record<string, Scenario>;

/** Each `?preview=` id and the view it shows. */
const MCP_VIEWS = {
  "mcp-day-view": { title: "Cadence day view v2 (MCP Apps, Ticket 437)", frameTitle: "Cadence day", html: DAY_VIEW_V2_HTML, states: DAY_V2_STATES },
  "mcp-day-v1-view": { title: "Cadence day view v1 (MCP Apps, Tickets 377 & 389)", frameTitle: "Cadence day", html: DAY_VIEW_HTML, states: DAY_STATES },
  "mcp-needs-decision-view": { title: "Cadence Needs decision view (MCP Apps, Ticket 434)", frameTitle: "Cadence Needs decision", html: NEEDS_DECISION_VIEW_HTML, states: NEEDS_DECISION_STATES },
  "mcp-behavior-preview-view": { title: "Cadence Behavior preview (MCP Apps, Ticket 435)", frameTitle: "Cadence Behavior preview", html: BEHAVIOR_PREVIEW_VIEW_HTML, states: BEHAVIOR_PREVIEW_STATES },
  "mcp-adherence-view": { title: "Cadence adherence view (MCP Apps, Ticket 436)", frameTitle: "Cadence adherence", html: ADHERENCE_VIEW_HTML, states: ADHERENCE_STATES },
} satisfies Record<string, BenchView>;

export type McpViewId = keyof typeof MCP_VIEWS;

type HostStyle = "cadence" | "claude";
type Theme = "light" | "dark";
type Width = "phone" | "desktop";

/** Claude's published style variables (design guidelines, read 2026-11-25). "cadence" sends none, so the view's own fallbacks show. */
const CLAUDE_VARIABLES: Record<Theme, Record<string, string>> = {
  light: {
    "--color-background-primary": "#FFFFFF", "--color-background-secondary": "#F5F4ED", "--color-background-inverse": "#141413",
    "--color-text-primary": "#141413", "--color-text-secondary": "#3D3D3A", "--color-text-inverse": "#FFFFFF", "--color-text-danger": "#7F2C28",
    "--color-text-disabled": "rgba(20, 20, 19, 0.5)", "--color-border-primary": "rgba(31, 30, 29, 0.4)", "--color-border-secondary": "rgba(31, 30, 29, 0.3)",
    "--color-ring-primary": "rgba(20, 20, 19, 0.7)",
  },
  dark: {
    "--color-background-primary": "#30302E", "--color-background-secondary": "#262624", "--color-background-inverse": "#FAF9F5",
    "--color-text-primary": "#FAF9F5", "--color-text-secondary": "#C2C0B6", "--color-text-inverse": "#141413", "--color-text-danger": "#EE8884",
    "--color-text-disabled": "rgba(250, 249, 245, 0.5)", "--color-border-primary": "rgba(222, 220, 209, 0.4)", "--color-border-secondary": "rgba(222, 220, 209, 0.3)",
    "--color-ring-primary": "rgba(250, 249, 245, 0.7)",
  },
};
const CLAUDE_SHARED = {
  "--font-sans": "system-ui, sans-serif", "--font-weight-normal": "400", "--font-weight-semibold": "600",
  "--font-text-xs-size": "12px", "--font-text-sm-size": "14px", "--font-text-md-size": "16px", "--font-heading-md-size": "16px",
  "--font-text-sm-line-height": "1.4", "--font-heading-md-line-height": "1.4", "--border-radius-md": "8px",
};
const WIDTHS: Record<Width, number> = { phone: 375, desktop: 720 };
const CARD: Record<HostStyle, Record<Theme, string>> = {
  cadence: { light: "#fdfcfb", dark: "#0a0b0c" },
  claude: { light: "#FFFFFF", dark: "#30302E" },
};

const variablesFor = (style: HostStyle, theme: Theme) => (style === "claude" ? { ...CLAUDE_VARIABLES[theme], ...CLAUDE_SHARED } : undefined);

function logLine(entry: MockHostLogEntry): string {
  if (entry.kind === "tool") return `tools/call ${entry.name} → ${entry.outcome}`;
  if (entry.kind === "model-context") return `ui/update-model-context: ${entry.text}`;
  return `${entry.method} (not answered)`;
}

/** The page passes the query values as they came; anything unknown falls back to the first choice. */
type BenchProps = Readonly<{ view: McpViewId; state?: string; theme?: string; host?: string; layout?: string }>;

export function McpViewBench(props: BenchProps) {
  const view: BenchView = MCP_VIEWS[props.view];
  const state = props.state && Object.hasOwn(view.states, props.state) ? props.state : "normal";
  const initialTheme: Theme = props.theme === "dark" ? "dark" : "light";
  const hostStyle: HostStyle = props.host === "claude" ? "claude" : "cadence";
  const width: Width = props.layout === "desktop" ? "desktop" : "phone";
  const scenario = view.states[state]!;
  const frame = useRef<HTMLIFrameElement | null>(null);
  const host = useRef<MockHost | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [height, setHeight] = useState(160);
  const [log, setLog] = useState<readonly string[]>([]);

  // The mock host listens before the frame gets its document, so the handshake is never missed.
  useEffect(() => {
    const mock = createMockHost({
      ...scenario.host,
      server: scenario.server(),
      theme: initialTheme,
      styleVariables: variablesFor(hostStyle, initialTheme),
      post: (message) => frame.current?.contentWindow?.postMessage(message, "*"),
      onSize: (size) => { if (typeof size.height === "number") setHeight(Math.ceil(size.height)); },
      onLog: (entry) => setLog((lines) => [...lines, logLine(entry)]),
    });
    host.current = mock;
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.current?.contentWindow) mock.receive(event.data);
    };
    window.addEventListener("message", onMessage);
    if (frame.current) frame.current.srcdoc = view.html;
    return () => window.removeEventListener("message", onMessage);
  }, [view, scenario, initialTheme, hostStyle]);

  const switchTheme = (next: Theme) => {
    setTheme(next);
    host.current?.setTheme(next, variablesFor(hostStyle, next));
  };

  const link = (query: Partial<{ state: string; theme: Theme; host: HostStyle; layout: Width }>) => {
    const all = { state, theme, host: hostStyle, layout: width, ...query };
    return `?preview=${props.view}&state=${all.state}&theme=${all.theme}&host=${all.host}&layout=${all.layout}`;
  };
  const choice = (current: boolean) => ({ fontWeight: current ? 700 : 400, textDecoration: current ? "none" : "underline" });

  return (
    <main style={{ fontFamily: "Arial, Helvetica, sans-serif", background: "#f5f5f5", color: "#171717", minHeight: "100dvh", padding: 16 }}>
      <div style={{ maxWidth: 1100, margin: "0 auto", display: "grid", gap: 16 }}>
        <a href="/design-system" style={{ textDecoration: "underline", fontSize: 14 }}>Back to the design-system bench</a>
        <header style={{ display: "grid", gap: 4 }}>
          <h1 style={{ fontSize: 20, margin: 0 }}>{view.title}</h1>
          <p style={{ fontSize: 14, margin: 0, maxWidth: "70ch" }}>
            The frame runs the shipped bundle in a sandbox with scripts only. A mock host on this page answers from fixtures. Nothing is saved.
          </p>
        </header>

        <nav aria-label="Fixture state" style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: 14 }}>
          {Object.entries(view.states).map(([id, { label }]) => (
            <a key={id} href={link({ state: id })} aria-current={id === state ? "page" : undefined} style={choice(id === state)}>{label}</a>
          ))}
        </nav>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px", fontSize: 14 }}>
          <span>
            Theme:{" "}
            <button type="button" data-bench-theme="light" aria-pressed={theme === "light"} style={{ ...choice(theme === "light"), marginRight: 8 }} onClick={() => switchTheme("light")}>Light</button>
            <button type="button" data-bench-theme="dark" aria-pressed={theme === "dark"} style={choice(theme === "dark")} onClick={() => switchTheme("dark")}>Dark</button>
          </span>
          <span>
            Host variables:{" "}
            <a href={link({ host: "cadence" })} style={{ ...choice(hostStyle === "cadence"), marginRight: 8 }}>None (Cadence fallbacks)</a>
            <a href={link({ host: "claude" })} style={choice(hostStyle === "claude")}>Claude&apos;s</a>
          </span>
          <span>
            Width:{" "}
            <a href={link({ layout: "phone" })} style={{ ...choice(width === "phone"), marginRight: 8 }}>Phone, 375px</a>
            <a href={link({ layout: "desktop" })} style={choice(width === "desktop")}>Desktop, 720px</a>
          </span>
        </div>
        <p style={{ fontSize: 14, margin: 0 }}><strong>{scenario.label}.</strong> {scenario.about}</p>

        <section aria-label="The view in its host frame" data-bench-card
          style={{ width: WIDTHS[width], maxWidth: "100%", background: CARD[hostStyle][theme], border: "1px solid #a3a3a3", borderRadius: 12, overflow: "hidden" }}>
          <iframe ref={frame} title={view.frameTitle} sandbox="allow-scripts"
            style={{ display: "block", width: "100%", height, border: 0, background: "transparent" }} />
        </section>

        <section aria-label="What the view sent to the host" style={{ fontSize: 13 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 4px" }}>Sent to the host</h2>
          {log.length === 0 ? <p style={{ margin: 0 }}>Nothing yet. Reads and writes from the view appear here.</p> : (
            <ol data-bench-log style={{ margin: 0, paddingLeft: 20, fontFamily: "ui-monospace, monospace" }}>
              {log.map((line, index) => <li key={index}>{line}</li>)}
            </ol>
          )}
        </section>
      </div>
    </main>
  );
}
