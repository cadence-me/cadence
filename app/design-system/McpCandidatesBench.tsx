"use client";

import { useState } from "react";

/**
 * Bench mocks for Ticket 388's four approved "before submission" MCP Apps views (D44):
 *   1. Needs decision triage (Ticket 424)
 *   2. Behavior preview and confirm (Ticket 425)
 *   3. Weekly / range adherence review (Ticket 426)
 *   4. Day view v2: day-note edit, Move/Undo and opportunities (Ticket 427)
 *
 * /design-system?preview=mcp-candidates&view=needs-decision|behavior-preview|adherence|day-v2&theme=light|dark&host=cadence|claude&layout=phone|desktop
 *
 * Host-aware outer card (light/dark, host paper ground) with Cadence's own visual grammar
 * inside: 0px square corners, Ash Line hairlines, Cold Surface note blocks, no-bold (400)
 * typography, tabular numerals, underlined secondary actions, and Monolith Blue / Rust Signal
 * semantic states with dark-mode contrast pairs. Fixture data only; nothing is saved.
 */
type CandidateId = "needs-decision" | "behavior-preview" | "adherence" | "day-v2";
type HostStyle = "cadence" | "claude";
type Theme = "light" | "dark";
type Width = "phone" | "desktop";

const CANDIDATES: Record<CandidateId, Readonly<{ ticket: string; label: string; uri: string; prompt: string; scopes: string }>> = {
  "needs-decision": {
    ticket: "Ticket 424",
    label: "1. Needs decision",
    uri: "ui://cadence/needs-decision/v1.html",
    prompt: "\"What still needs a decision?\"",
    scopes: "cadence.read + cadence.occurrences.write",
  },
  "behavior-preview": {
    ticket: "Ticket 425",
    label: "2. Behavior preview & create",
    uri: "ui://cadence/behavior-preview/v1.html",
    prompt: "\"Create a daily morning skincare routine with 3 steps at 7:30am\"",
    scopes: "cadence.read + cadence.behaviors.write",
  },
  adherence: {
    ticket: "Ticket 426",
    label: "3. Adherence review",
    uri: "ui://cadence/adherence/v1.html",
    prompt: "\"How did my week go?\"",
    scopes: "cadence.read only",
  },
  "day-v2": {
    ticket: "Ticket 427",
    label: "4. Day view v2",
    uri: "ui://cadence/day/v2.html",
    prompt: "\"Show my Cadence day\" (day-note edit, Move/Undo, opportunities)",
    scopes: "cadence.read + cadence.occurrences.write",
  },
};

const WIDTHS: Record<Width, number> = { phone: 375, desktop: 720 };

function paletteFor(host: HostStyle, theme: Theme) {
  if (theme === "dark") {
    return {
      bg: host === "claude" ? "#30302E" : "oklch(14.89% 0.0027 248.1)",
      surface: "oklch(22% 0.004 248)",
      fg: host === "claude" ? "#FAF9F5" : "oklch(96.97% 0.0017 247.8)",
      muted: host === "claude" ? "#C2C0B6" : "oklch(74% 0.012 245.3)",
      line: "oklch(40% 0.006 248)",
      primary: "oklch(72% 0.1 250)",
      primaryFg: "oklch(14.89% 0.0027 248.1)",
      accent: "oklch(74% 0.13 33.1)",
      accentFg: "oklch(14.89% 0.0027 248.1)",
    };
  }
  return {
    bg: host === "claude" ? "#FFFFFF" : "oklch(99.16% 0.0017 67.8)",
    surface: "oklch(96.97% 0.0017 247.8)",
    fg: host === "claude" ? "#141413" : "oklch(14.89% 0.0027 248.1)",
    muted: host === "claude" ? "#3D3D3A" : "oklch(52.59% 0.0187 245.3)",
    line: "oklch(83% 0.006 248)",
    primary: "#3572b3",
    primaryFg: "oklch(99.16% 0.0017 67.8)",
    accent: "oklch(57.69% 0.1656 33.1)",
    accentFg: "oklch(99.16% 0.0017 67.8)",
  };
}

type BenchProps = Readonly<{ view?: string; theme?: string; host?: string; layout?: string }>;

export function McpCandidatesBench(props: BenchProps) {
  const view: CandidateId = props.view && props.view in CANDIDATES ? (props.view as CandidateId) : "needs-decision";
  const initialTheme: Theme = props.theme === "dark" ? "dark" : "light";
  const hostStyle: HostStyle = props.host === "claude" ? "claude" : "cadence";
  const width: Width = props.layout === "desktop" ? "desktop" : "phone";
  const [theme, setTheme] = useState<Theme>(initialTheme);

  // Interactive fixture state
  const [ndStatuses, setNdStatuses] = useState<Record<string, "unresolved" | "completed" | "not_completed">>({
    nd1: "unresolved",
    nd2: "unresolved",
    nd3: "unresolved",
  });
  const [ndNotes, setNdNotes] = useState<Record<string, string>>({ nd2: "Long flight home" });
  const [ndEditing, setNdEditing] = useState<string | null>(null);
  const [ndDraft, setNdDraft] = useState("");

  const [bpTitle, setBpTitle] = useState("Morning skincare");
  const [bpTime, setBpTime] = useState("07:30");
  const [bpCreated, setBpCreated] = useState(false);

  const [adhRange, setAdhRange] = useState<"7d" | "30d">("7d");

  const [d2DayNote, setD2DayNote] = useState("Back from travel, keeping afternoon light.");
  const [d2EditingNote, setD2EditingNote] = useState(false);
  const [d2NoteDraft, setD2NoteDraft] = useState(d2DayNote);
  const [d2MoveOpen, setD2MoveOpen] = useState(true);
  const [d2Time, setD2Time] = useState("08:00");
  const [d2Moved, setD2Moved] = useState(false);
  const [d2AddedOpp, setD2AddedOpp] = useState(false);

  const p = paletteFor(hostStyle, theme);
  const current = CANDIDATES[view];

  const link = (query: Partial<{ view: CandidateId; theme: Theme; host: HostStyle; layout: Width }>) => {
    const all = { view, theme, host: hostStyle, layout: width, ...query };
    return `?preview=mcp-candidates&view=${all.view}&theme=${all.theme}&host=${all.host}&layout=${all.layout}`;
  };
  const choice = (active: boolean) => ({ fontWeight: active ? 700 : 400, textDecoration: active ? "none" : "underline" });

  const boxBtn = (active: boolean, kind: "primary" | "accent" = "primary"): React.CSSProperties => ({
    minWidth: 44,
    minHeight: 44,
    padding: "0 12px",
    borderRadius: 0,
    border: `1px solid ${active ? (kind === "accent" ? p.accent : p.primary) : p.line}`,
    background: active ? (kind === "accent" ? p.accent : p.primary) : "transparent",
    color: active ? (kind === "accent" ? p.accentFg : p.primaryFg) : p.fg,
    font: "inherit",
    fontWeight: 400,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  const textBtn: React.CSSProperties = {
    minWidth: 44,
    minHeight: 44,
    padding: "0 6px",
    border: 0,
    borderRadius: 0,
    background: "transparent",
    color: p.fg,
    font: "inherit",
    fontWeight: 400,
    textDecoration: "underline",
    textUnderlineOffset: 3,
    textDecorationThickness: 1,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };

  const remainingNd = Object.values(ndStatuses).filter((s) => s === "unresolved").length;
  const adhRows = adhRange === "7d"
    ? [
        { name: "Stretch", pct: 100, ratio: "7/7" },
        { name: "Morning skincare", pct: 86, ratio: "6/7" },
        { name: "Gym", pct: 67, ratio: "2/3" },
        { name: "Read 20 pages", pct: 57, ratio: "4/7" },
      ]
    : [
        { name: "Stretch", pct: 93, ratio: "28/30" },
        { name: "Morning skincare", pct: 87, ratio: "26/30" },
        { name: "Gym", pct: 75, ratio: "9/12" },
        { name: "Read 20 pages", pct: 61, ratio: "11/18" },
      ];

  return (
    <main style={{ fontFamily: "Arial, Helvetica, sans-serif", background: "#f5f5f5", color: "#171717", minHeight: "100dvh", padding: 16 }}>
      <div style={{ maxWidth: 1100, margin: "0 auto", display: "grid", gap: 16 }}>
        <a href="/design-system" style={{ textDecoration: "underline", fontSize: 14 }}>Back to the design-system bench</a>
        <header style={{ display: "grid", gap: 4 }}>
          <h1 style={{ fontSize: 20, margin: 0 }}>MCP Apps candidate mocks (Ticket 388, D44)</h1>
          <p style={{ fontSize: 14, margin: 0, maxWidth: "74ch" }}>
            Fixture-only mocks for the four approved pre-submission views using Cadence&apos;s visual grammar inside a host-aware card:
            0px square corners, Ash Line hairlines, Cold Surface note blocks, no-bold (400) typography, tabular numerals, underlined secondary actions,
            and Monolith Blue / Rust Signal semantic states.
          </p>
        </header>

        <nav aria-label="Candidate view" style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", fontSize: 14 }}>
          {(Object.keys(CANDIDATES) as CandidateId[]).map((id) => (
            <a key={id} href={link({ view: id })} aria-current={id === view ? "page" : undefined} style={choice(id === view)}>
              {CANDIDATES[id].label}
            </a>
          ))}
        </nav>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px", fontSize: 14 }}>
          <span>
            Theme:{" "}
            <button type="button" aria-pressed={theme === "light"} style={{ ...choice(theme === "light"), marginRight: 8 }} onClick={() => setTheme("light")}>Light</button>
            <button type="button" aria-pressed={theme === "dark"} style={choice(theme === "dark")} onClick={() => setTheme("dark")}>Dark</button>
          </span>
          <span>
            Host ground:{" "}
            <a href={link({ host: "cadence" })} style={{ ...choice(hostStyle === "cadence"), marginRight: 8 }}>Cadence</a>
            <a href={link({ host: "claude" })} style={choice(hostStyle === "claude")}>Claude</a>
          </span>
          <span>
            Width:{" "}
            <a href={link({ layout: "phone" })} style={{ ...choice(width === "phone"), marginRight: 8 }}>Phone, 375px</a>
            <a href={link({ layout: "desktop" })} style={choice(width === "desktop")}>Desktop, 720px</a>
          </span>
        </div>

        <p style={{ fontSize: 13, margin: 0, color: "#404040" }}>
          <strong>{current.ticket}</strong> · {current.uri} · Opens from {current.prompt} · Scopes: <code>{current.scopes}</code>
        </p>

        <section
          aria-label="Mock host frame"
          data-mcp-candidate-frame={view}
          style={{
            width: WIDTHS[width],
            maxWidth: "100%",
            background: p.bg,
            color: p.fg,
            border: `1px solid ${p.line}`,
            borderRadius: 12,
            padding: 12,
            fontFamily: '"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif',
            fontSize: 14,
            lineHeight: 1.45,
            fontWeight: 400,
          }}
        >
          {view === "needs-decision" ? (
            <div style={{ display: "grid", gap: 10 }}>
              <header>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 400, lineHeight: 1.25 }}>Needs decision</h2>
                <p style={{ margin: 0, color: p.muted, fontVariantNumeric: "tabular-nums" }}>
                  {remainingNd === 0 ? "All caught up for these days." : `${remainingNd} earlier ${remainingNd === 1 ? "item needs" : "items need"} a decision`}
                </p>
              </header>
              {[
                { day: "Yesterday, Sunday, December 20", items: [{ id: "nd1", time: "21:00", title: "Read 20 pages" }, { id: "nd2", time: "22:15", title: "Journal" }] },
                { day: "Saturday, December 19", items: [{ id: "nd3", time: "08:00", title: "Stretch" }] },
              ].map((group) => (
                <div key={group.day} style={{ display: "grid", gap: 4 }}>
                  <p style={{ margin: 0, fontSize: 12, letterSpacing: "0.04em", textTransform: "uppercase", color: p.muted }}>{group.day}</p>
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, borderTop: `1px solid ${p.line}` }}>
                    {group.items.map((item) => {
                      const st = ndStatuses[item.id];
                      const note = ndNotes[item.id] ?? "";
                      const editing = ndEditing === item.id;
                      const toggle = (next: "completed" | "not_completed") =>
                        setNdStatuses((prev) => ({ ...prev, [item.id]: prev[item.id] === next ? "unresolved" : next }));
                      return (
                        <li key={item.id} style={{ display: "grid", gap: 6, padding: "8px 0", borderBottom: `1px solid ${p.line}` }}>
                          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
                              <span style={{ color: p.muted, fontVariantNumeric: "tabular-nums" }}>{item.time}</span>
                              <span style={{ fontSize: 16 }}>{item.title}</span>
                              {st !== "unresolved" ? (
                                <span style={{ flexBasis: "100%", fontSize: 12, color: p.muted }}>{st === "completed" ? "Completed" : "Not Completed"}</span>
                              ) : null}
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                              <button type="button" aria-pressed={st === "completed"} style={boxBtn(st === "completed", "primary")} onClick={() => toggle("completed")}>Completed</button>
                              <button type="button" aria-pressed={st === "not_completed"} style={boxBtn(st === "not_completed", "accent")} onClick={() => toggle("not_completed")}>Not Completed</button>
                              <button type="button" style={textBtn} onClick={() => { setNdEditing(editing ? null : item.id); setNdDraft(note); }}>
                                {note ? "Edit note" : "Note"}
                              </button>
                            </div>
                          </div>
                          {note && !editing ? <p style={{ margin: 0, padding: "8px 12px", background: p.surface }}>{note}</p> : null}
                          {editing ? (
                            <div style={{ display: "grid", gap: 8 }}>
                              <textarea
                                value={ndDraft}
                                onChange={(e) => setNdDraft(e.target.value)}
                                rows={2}
                                style={{ width: "100%", padding: 8, border: `1px solid ${p.line}`, borderRadius: 0, background: "transparent", color: p.fg, font: "inherit", fontSize: 16 }}
                              />
                              <div style={{ display: "flex", gap: 8 }}>
                                <button type="button" style={boxBtn(true, "primary")} onClick={() => { setNdNotes((prev) => ({ ...prev, [item.id]: ndDraft })); setNdEditing(null); }}>Save note</button>
                                <button type="button" style={textBtn} onClick={() => setNdEditing(null)}>Cancel</button>
                              </div>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
              <div>
                <button type="button" style={textBtn}>Load earlier days (3 more)</button>
              </div>
            </div>
          ) : null}

          {view === "behavior-preview" ? (
            <div style={{ display: "grid", gap: 10 }}>
              <header>
                <p style={{ margin: 0, fontSize: 12, letterSpacing: "0.04em", textTransform: "uppercase", color: p.muted }}>Proposed Behavior</p>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 400, lineHeight: 1.25 }}>{bpCreated ? `Created: ${bpTitle}` : bpTitle}</h2>
                <p style={{ margin: 0, color: p.muted }}>Health · Routine with 3 steps</p>
              </header>
              <div style={{ padding: "8px 12px", background: p.surface, display: "grid", gap: 6 }}>
                <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "92px minmax(0, 1fr)", gap: "4px 10px" }}>
                  <dt style={{ color: p.muted }}>Schedule</dt><dd style={{ margin: 0, fontVariantNumeric: "tabular-nums" }}>Daily at {bpTime}</dd>
                  <dt style={{ color: p.muted }}>Length</dt><dd style={{ margin: 0, fontVariantNumeric: "tabular-nums" }}>15 min (intended)</dd>
                  <dt style={{ color: p.muted }}>Reminders</dt><dd style={{ margin: 0 }}>At start time</dd>
                </dl>
                <ul style={{ listStyle: "none", margin: "4px 0 0", padding: 0, borderTop: `1px solid ${p.line}` }}>
                  {["1. Cleanser", "2. Vitamin C serum", "3. Sunscreen"].map((step) => (
                    <li key={step} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: `1px solid ${p.line}` }}>
                      <span>{step}</span>
                      <span style={{ color: p.muted, fontSize: 12 }}>Follows parent</span>
                    </li>
                  ))}
                </ul>
              </div>
              {!bpCreated ? (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 96px", gap: 8 }}>
                    <label style={{ display: "grid", gap: 4, fontSize: 12, color: p.muted }}>
                      Title
                      <input value={bpTitle} onChange={(e) => setBpTitle(e.target.value)} style={{ padding: 8, border: `1px solid ${p.line}`, borderRadius: 0, background: "transparent", color: p.fg, font: "inherit", fontSize: 16 }} />
                    </label>
                    <label style={{ display: "grid", gap: 4, fontSize: 12, color: p.muted }}>
                      Time
                      <input value={bpTime} onChange={(e) => setBpTime(e.target.value)} style={{ padding: 8, border: `1px solid ${p.line}`, borderRadius: 0, background: "transparent", color: p.fg, font: "inherit", fontSize: 16, fontVariantNumeric: "tabular-nums" }} />
                    </label>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button type="button" style={boxBtn(true, "primary")} onClick={() => setBpCreated(true)}>Create Behavior</button>
                    <button type="button" style={textBtn} onClick={() => setBpCreated(false)}>Cancel</button>
                  </div>
                </>
              ) : (
                <div style={{ padding: "8px 12px", background: p.surface, display: "grid", gap: 6 }}>
                  <p style={{ margin: 0, fontStyle: "italic" }}>Saved to Cadence. First Occurrence scheduled for tomorrow at {bpTime}.</p>
                  <div><button type="button" style={textBtn} onClick={() => setBpCreated(false)}>Reset preview</button></div>
                </div>
              )}
            </div>
          ) : null}

          {view === "adherence" ? (
            <div style={{ display: "grid", gap: 10 }}>
              <header style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 18, fontWeight: 400, lineHeight: 1.25 }}>Adherence</h2>
                  <p style={{ margin: 0, color: p.muted }}>{adhRange === "7d" ? "December 15 to 21" : "November 22 to December 21"} · Read-only</p>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" aria-pressed={adhRange === "7d"} style={boxBtn(adhRange === "7d", "primary")} onClick={() => setAdhRange("7d")}>7 days</button>
                  <button type="button" aria-pressed={adhRange === "30d"} style={boxBtn(adhRange === "30d", "primary")} onClick={() => setAdhRange("30d")}>30 days</button>
                </div>
              </header>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                {[
                  { val: adhRange === "7d" ? "79%" : "82%", lbl: "Adherence" },
                  { val: adhRange === "7d" ? "19 / 24" : "74 / 90", lbl: "Resolved" },
                  { val: adhRange === "7d" ? "2" : "4", lbl: "Unresolved (excl.)" },
                ].map((stat) => (
                  <div key={stat.lbl} style={{ padding: "8px 10px", background: p.surface }}>
                    <div style={{ fontSize: 18, fontVariantNumeric: "tabular-nums" }}>{stat.val}</div>
                    <div style={{ fontSize: 12, color: p.muted }}>{stat.lbl}</div>
                  </div>
                ))}
              </div>
              <div style={{ padding: "8px 12px", background: p.surface }}>
                <p style={{ margin: 0, fontSize: 12, letterSpacing: "0.04em", textTransform: "uppercase", color: p.muted }}>Period split</p>
                <p style={{ margin: "2px 0 0", fontVariantNumeric: "tabular-nums" }}>Outside Periods: 86% (12/14) · During Travel: 70% (7/10)</p>
              </div>
              <ul style={{ listStyle: "none", margin: 0, padding: 0, borderTop: `1px solid ${p.line}` }}>
                {adhRows.map((row) => (
                  <li key={row.name} style={{ display: "grid", gap: 6, padding: "8px 0", borderBottom: `1px solid ${p.line}` }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span>{row.name}</span>
                      <span style={{ color: p.muted, fontVariantNumeric: "tabular-nums" }}>{row.pct}% ({row.ratio})</span>
                    </div>
                    <div style={{ height: 6, background: p.surface, border: `1px solid ${p.line}` }}>
                      <div style={{ height: "100%", width: `${row.pct}%`, background: p.primary }} />
                    </div>
                  </li>
                ))}
              </ul>
              <p style={{ margin: 0, fontSize: 12, color: p.muted }}>Added opportunities completed: {adhRange === "7d" ? 3 : 11} (counted apart). No streaks.</p>
            </div>
          ) : null}

          {view === "day-v2" ? (
            <div style={{ display: "grid", gap: 10 }}>
              <header>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 400, lineHeight: 1.25 }}>Today</h2>
                <p style={{ margin: 0, color: p.muted }}>Monday, December 21</p>
              </header>
              <section style={{ padding: "8px 12px", background: p.surface, display: "grid", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 12, letterSpacing: "0.04em", textTransform: "uppercase", color: p.muted }}>Day note</span>
                  <button type="button" style={textBtn} onClick={() => { setD2EditingNote(!d2EditingNote); setD2NoteDraft(d2DayNote); }}>
                    {d2EditingNote ? "Cancel" : "Edit day note"}
                  </button>
                </div>
                {d2EditingNote ? (
                  <div style={{ display: "grid", gap: 8 }}>
                    <textarea value={d2NoteDraft} onChange={(e) => setD2NoteDraft(e.target.value)} rows={2} style={{ width: "100%", padding: 8, border: `1px solid ${p.line}`, borderRadius: 0, background: "transparent", color: p.fg, font: "inherit", fontSize: 16 }} />
                    <div><button type="button" style={boxBtn(true, "primary")} onClick={() => { setD2DayNote(d2NoteDraft); setD2EditingNote(false); }}>Save day note</button></div>
                  </div>
                ) : (
                  <p style={{ margin: 0 }}>{d2DayNote}</p>
                )}
              </section>
              <ul style={{ listStyle: "none", margin: 0, padding: 0, borderTop: `1px solid ${p.line}` }}>
                <li style={{ display: "grid", gap: 6, padding: "8px 0", borderBottom: `1px solid ${p.line}` }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
                      <span style={{ color: p.muted, fontVariantNumeric: "tabular-nums" }}>{d2Time}</span>
                      <span style={{ fontSize: 16 }}>Stretch</span>
                      {d2Moved ? <span style={{ flexBasis: "100%", fontSize: 12, color: p.muted }}>Moved from 08:00</span> : null}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button type="button" style={boxBtn(false)}>Completed</button>
                      <button type="button" aria-expanded={d2MoveOpen} style={textBtn} onClick={() => setD2MoveOpen(!d2MoveOpen)}>Move</button>
                    </div>
                  </div>
                  {d2MoveOpen ? (
                    <div style={{ padding: "8px 12px", background: p.surface, display: "grid", gap: 6 }}>
                      <p style={{ margin: 0, fontSize: 12, color: p.muted }}>Move for today only (schedule stays 08:00):</p>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        {["12:30", "17:15", "19:00"].map((slot) => (
                          <button key={slot} type="button" aria-pressed={d2Time === slot} style={boxBtn(d2Time === slot, "primary")} onClick={() => { setD2Time(slot); setD2Moved(true); }}>
                            {slot}
                          </button>
                        ))}
                        {d2Moved ? <button type="button" style={textBtn} onClick={() => { setD2Time("08:00"); setD2Moved(false); }}>Undo move</button> : null}
                      </div>
                    </div>
                  ) : null}
                </li>
                {d2AddedOpp ? (
                  <li style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: `1px solid ${p.line}` }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
                      <span style={{ color: p.muted, fontVariantNumeric: "tabular-nums" }}>16:00</span>
                      <span style={{ fontSize: 16 }}>Mobility walk</span>
                      <span style={{ flexBasis: "100%", fontSize: 12, color: p.muted }}>Added opportunity</span>
                    </div>
                    <button type="button" style={textBtn} onClick={() => setD2AddedOpp(false)}>Remove</button>
                  </li>
                ) : null}
              </ul>
              <div>
                <button type="button" style={textBtn} onClick={() => setD2AddedOpp(true)}>+ Add opportunity to today</button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
