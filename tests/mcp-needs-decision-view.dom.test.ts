// Ticket 434: the "Cadence Needs decision" MCP Apps view. Every test drives the shipped
// bundle (lib/mcp/apps/needs-decision-view-html.ts) through a mock MCP Apps host, with no
// network. Rows, notes and refusals share the Day view's code and its tests
// (tests/mcp-day-view.dom.test.ts); this file covers what differs.
import { afterEach, describe, expect, it } from "vitest";

import { NEEDS_DECISION_VIEW_HTML } from "@/lib/mcp/apps/needs-decision-view-html";
import { noticeText } from "@cadence/core/notices";
import { FIXTURE_NEEDS_DECISION, HOSTILE_NOTE_TEXT, type FixtureNeedsDecision } from "@/packages/mcp-views/src/fixtures";
import { READ_ONLY_SCOPES } from "@/packages/mcp-views/src/mock-host";
import { createNeedsDecisionServer, type MockNeedsDecisionServer } from "@/packages/mcp-views/src/mock-servers";
import { inlineScript, mountView, type MountedView, type MountOptions } from "./helpers/view-harness";

let mounted: MountedView | null = null;
async function mount(fixture: FixtureNeedsDecision, options: Omit<MountOptions, "server"> = {}): Promise<{ v: MountedView; server: MockNeedsDecisionServer }> {
  const server = createNeedsDecisionServer(fixture);
  mounted = await mountView(NEEDS_DECISION_VIEW_HTML, { ...options, server });
  return { v: mounted, server };
}
afterEach(() => { mounted?.close(); mounted = null; });

const action = (row: Element, name: string) => row.querySelector<HTMLButtonElement>(`:scope > .row-main [data-action="${name}"], :scope > .editor [data-action="${name}"]`);
const text = (element: Element | null | undefined) => element?.textContent ?? null;
const remaining = (v: MountedView) => text(v.main().querySelector("[data-remaining]"));
const dates = (v: MountedView) => [...v.main().querySelectorAll<HTMLElement>("[data-date]")].map((section) => section.dataset.date);
const alert = (v: MountedView) => text(v.main().querySelector('[role="alert"]'));
const loadEarlier = (v: MountedView) => v.main().querySelector<HTMLButtonElement>('[data-action="load-earlier"]');
const WRITE_CONTROLS = '[data-action="completed"], [data-action="not_completed"], [data-action="note"], [data-action="save-note"]';

describe("Cadence Needs decision view: reading", () => {
  it("groups items by date, newest first, under the count that is left", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.normal());
    expect(text(v.main().querySelector("h1"))).toBe("Needs decision");
    expect(remaining(v)).toBe("5 earlier items need a decision");
    expect([...v.main().querySelectorAll("h2")].map(text)).toEqual(["Tuesday, November 24", "Sunday, November 22"]);
    expect(dates(v)).toEqual(["2026-11-24", "2026-11-22"]);
    // A routine slot is one row in its own day.
    const first = v.main().querySelector('[data-date="2026-11-24"]')!;
    expect([...first.querySelectorAll(":scope > ul > li")].map((row) => text(row.querySelector(".title")))).toEqual(["Skin routine", "Morning walk"]);
    expect(loadEarlier(v)).toBeNull();
    expect(v.errors).toEqual([]);
  });

  it("says when nothing is left, and when more than 100 are", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.empty());
    expect(remaining(v)).toBe(noticeText("needs-decision-view.empty"));
    expect(v.main().querySelector("ul.rows")).toBeNull();
    v.close();
    expect(remaining((await mount(FIXTURE_NEEDS_DECISION.over100())).v)).toBe("More than 100 earlier items need a decision");
  });

  it("shows placeholders until a result arrives, and says so when none will", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.normal(), { result: "never" });
    expect(text(v.main().querySelector('[role="status"]'))).toBe(noticeText("needs-decision-view.loading"));
    v.close();
    expect(alert((await mount(FIXTURE_NEEDS_DECISION.normal(), { result: "cancelled" })).v)).toBe(noticeText("needs-decision-view.unavailable"));
  });
});

describe("Cadence Needs decision view: deciding", () => {
  it("marks an item, lowers the count, keeps the row so it can be changed, and tells the model", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.normal());
    await v.click(action(v.row("Morning walk"), "completed"));
    expect(v.toolCalls("set_occurrence_status")[0]).toMatchObject({ outcome: "ok", arguments: { status: "completed", expected_status: "unresolved", idempotency_key: expect.stringMatching(/^view-[0-9a-f]{32}$/) } });
    expect(v.toolCalls().map((entry) => entry.name)).toEqual(["set_occurrence_status", "show_needs_decision"]);
    expect(remaining(v)).toBe("4 earlier items need a decision");
    expect(v.row("Morning walk").dataset.status).toBe("completed");
    expect(v.modelContext()).toEqual(["Morning walk: Completed (set by the person in the Cadence Needs decision view)"]);
    // The same button returns it to Unresolved, and the count goes back up.
    await v.click(action(v.row("Morning walk"), "completed"));
    expect(v.toolCalls("set_occurrence_status")[1]?.arguments).toMatchObject({ status: "unresolved", expected_status: "completed" });
    expect(remaining(v)).toBe("5 earlier items need a decision");
  });

  it("says nothing is left after the last decision, with the decided row still listed", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.allDecided());
    expect(remaining(v)).toBe(noticeText("needs-decision-view.empty"));
    expect(v.row("Morning walk").dataset.status).toBe("completed");
  });

  it("marks a routine slot by naming the steps on screen, never the whole slot", async () => {
    const { v, server } = await mount(FIXTURE_NEEDS_DECISION.normal());
    await v.click(action(v.row("Skin routine"), "not_completed"));
    const ids = server.days()[0]!.parent_groups[0]!.occurrence_ids;
    const [call] = v.toolCalls("set_parent_occurrence_status");
    expect(call).toMatchObject({ outcome: "ok", arguments: { status: "not_completed", occurrence_ids: ids, expected_statuses: ids.map((occurrence_id) => ({ occurrence_id, status: "unresolved" })) } });
    // A slot key would also reach steps this view does not list.
    expect(call!.arguments).not.toHaveProperty("slot_key");
    expect(remaining(v)).toBe("3 earlier items need a decision");
  });

  it("saves a note with its revision and never sends the text to the model", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.normal());
    await v.click(action(v.row("Vitamins"), "note"));
    await v.type(v.row("Vitamins").querySelector("textarea")!, "SECRET-NOTE-TEXT");
    await v.click(action(v.row("Vitamins"), "save-note"));
    expect(v.toolCalls("update_occurrence_note")[0]).toMatchObject({ outcome: "ok", arguments: { note: "SECRET-NOTE-TEXT", expected_revision: "r1-2" } });
    expect(text(v.row("Vitamins").querySelector("[data-note]"))).toBe("SECRET-NOTE-TEXT");
    expect(v.modelContext().join()).not.toContain("SECRET");
  });

  it("reloads on a conflict and sends nothing again; a refused note keeps the draft beside the saved note", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.normal(), { writes: "conflict-once" });
    await v.click(action(v.row("Vitamins"), "note"));
    await v.type(v.row("Vitamins").querySelector("textarea")!, "My draft");
    await v.click(action(v.row("Vitamins"), "save-note"));
    expect(v.toolCalls().map((entry) => `${entry.name}:${entry.outcome}`)).toEqual(["update_occurrence_note:conflict", "show_needs_decision:ok"]);
    expect(alert(v)).toBe(`Not changed. ${noticeText("day-view.conflict")}`);
    expect(v.row("Vitamins").querySelector("textarea")!.value).toBe("My draft");
    expect(text(v.row("Vitamins").querySelector("[data-note-current] .note"))).toBe("Changed on another device.");
  });

  it("says a saved change could not be read back", async () => {
    const { v, server } = await mount(FIXTURE_NEEDS_DECISION.normal());
    server.failReads("service_unavailable");
    await v.click(action(v.row("Morning walk"), "completed"));
    expect(alert(v)).toBe(`Out of date. ${noticeText("needs-decision-view.reload-failed")}`);
  });
});

describe("Cadence Needs decision view: earlier days", () => {
  it("loads five days at a time, then reads every loaded day again after a write", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.manyDays());
    expect(dates(v)).toHaveLength(5);
    await v.click(loadEarlier(v));
    expect(v.toolCalls("show_needs_decision")[0]?.arguments).toEqual({ before_local_date: "2026-11-20" });
    await v.click(loadEarlier(v));
    await v.click(loadEarlier(v));
    expect(dates(v)).toHaveLength(20);
    expect(new Set(dates(v)).size).toBe(20);
    expect(remaining(v)).toBe("20 earlier items need a decision");
    expect(loadEarlier(v)).toBeNull();

    // One call returns 14 days at most, so the reload takes two and loses no day.
    await v.click(action(v.row("Read, 18 back"), "completed"));
    expect(v.toolCalls("show_needs_decision").slice(3).map((entry) => entry.arguments)).toEqual([{ max_days: 14 }, { before_local_date: "2026-11-11", max_days: 6 }]);
    expect(dates(v)).toHaveLength(20);
    expect(v.row("Read, 18 back").dataset.status).toBe("completed");
    expect(remaining(v)).toBe("19 earlier items need a decision");
  });

  it("keeps the days on screen when earlier days do not load, and lets the person try again", async () => {
    const { v, server } = await mount(FIXTURE_NEEDS_DECISION.manyDays());
    server.failReads("service_unavailable");
    await v.click(loadEarlier(v));
    expect(alert(v)).toBe(`Not loaded. ${noticeText("needs-decision-view.earlier-failed")}`);
    expect(dates(v)).toHaveLength(5);
    server.failReads("rate_limited");
    await v.click(loadEarlier(v));
    expect(alert(v)).toBe(`Not loaded. ${noticeText("needs-decision-view.earlier-limited", { seconds: 1 })}`);
    expect(loadEarlier(v)!.disabled).toBe(true);
    server.failReads(null);
    await v.waitFor(() => !loadEarlier(v)!.disabled, "the wait to end");
    await v.click(loadEarlier(v));
    expect(dates(v)).toHaveLength(10);
    expect(v.main().querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Cadence Needs decision view: read-only and offline", () => {
  it("replaces the controls with the reconnect line for a read-only grant, and still loads earlier days", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.manyDays(), { scopes: READ_ONLY_SCOPES });
    expect(text(v.main().querySelector("[data-reconnect]"))).toBe("Reconnect to allow changes");
    expect(v.main().querySelectorAll(WRITE_CONTROLS)).toHaveLength(0);
    await v.click(loadEarlier(v));
    expect(dates(v)).toHaveLength(10);
    expect(v.main().querySelectorAll(WRITE_CONTROLS)).toHaveLength(0);
  });

  it("shows hostile text as text and makes no network request", async () => {
    const { v } = await mount(FIXTURE_NEEDS_DECISION.hostile());
    expect(v.main().querySelectorAll("img, script, style, b, iframe, link, object, embed, a")).toHaveLength(0);
    expect(text(v.main().querySelector("[data-note]"))).toBe(HOSTILE_NOTE_TEXT);
    await v.click(v.main().querySelector('li [data-action="completed"]'));
    expect(v.network).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.host.log.filter((entry) => entry.kind === "other")).toEqual([]);
  });

  it("is one self-contained file with no network or storage call", () => {
    const script = inlineScript(NEEDS_DECISION_VIEW_HTML);
    const markup = NEEDS_DECISION_VIEW_HTML.replace(script, "").replace(/<style[^>]*>[\s\S]*?<\/style>/g, "");
    expect(/https?:|\/\/|\s(?:src|href)\s*=/i.test(markup)).toBe(false);
    expect(/url\(|@import|@font-face/i.test(NEEDS_DECISION_VIEW_HTML.replace(script, ""))).toBe(false);
    for (const pattern of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource/, /sendBeacon/, /localStorage/, /document\.cookie/, /\beval\s*\(/]) {
      expect(pattern.test(script), String(pattern)).toBe(false);
    }
  });
});
