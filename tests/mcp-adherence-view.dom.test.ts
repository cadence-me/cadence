// Ticket 436: the "Cadence adherence" MCP Apps view. Every test drives the shipped bundle
// (lib/mcp/apps/adherence-view-html.ts) through a mock MCP Apps host, with no network.
import { afterEach, describe, expect, it } from "vitest";

import { ADHERENCE_VIEW_HTML } from "@/lib/mcp/apps/adherence-view-html";
import { noticeText } from "@cadence/core/notices";
import { FIXTURE_ADHERENCE, type FixtureAdherenceId } from "@/packages/mcp-views/src/fixtures";
import { READ_ONLY_SCOPES } from "@/packages/mcp-views/src/mock-host";
import { createAdherenceServer } from "@/packages/mcp-views/src/mock-servers";
import { inlineScript, mountView, type MountedView, type MountOptions } from "./helpers/view-harness";

let mounted: MountedView | null = null;
async function mount(id: FixtureAdherenceId, options: Omit<MountOptions, "server"> = {}) {
  const server = createAdherenceServer(FIXTURE_ADHERENCE[id]());
  mounted = await mountView(ADHERENCE_VIEW_HTML, { ...options, server });
  return { v: mounted, server };
}
afterEach(() => { mounted?.close(); mounted = null; });

const text = (element: Element | null | undefined) => element?.textContent ?? null;
const find = (v: MountedView, selector: string) => v.main().querySelector(selector);
const stat = (v: MountedView, id: string) => text(find(v, `[data-stat="${id}"] dd`));
const range = (v: MountedView, days: number) => find(v, `[data-days="${days}"]`);
const pressed = (v: MountedView) => [7, 30].filter((days) => range(v, days)!.getAttribute("aria-pressed") === "true");
const rows = (v: MountedView) => [...v.main().querySelectorAll("[data-behavior]")];

describe("Cadence adherence view", () => {
  it("shows the range, the server's counts, the Period split and one bar per Behavior", async () => {
    const { v } = await mount("normal");
    expect(text(find(v, "[data-range]"))).toBe("November 19 to 25 · Read-only");
    expect([stat(v, "rate"), stat(v, "resolved"), stat(v, "unresolved")]).toEqual(["79%", "19 / 24", "2"]);
    expect([...v.main().querySelectorAll("[data-period-split] dl > div")].map((row) => [...row.children].map(text))).toEqual([["Outside Periods", "86% (12/14)"], ["During Travel", "70% (7/10)"]]);
    expect(rows(v).map((row) => text(row.querySelector(".rate-line")))).toEqual(["Vitamins100% (7/7)", "Morning walk71% (5/7)", "Read67% (4/6)", "Gym75% (3/4)"]);
    expect(rows(v)[0]!.querySelector<HTMLElement>(".bar > div")!.style.width).toBe("100%");
    expect(text(find(v, "[data-opportunities]"))).toBe("Added opportunities completed: 3 (counted apart).");
    expect(text(v.main())).not.toMatch(/streak/i);
  });

  it("switches between 7 and 30 days with one read each and no write", async () => {
    const { v } = await mount("normal");
    expect(pressed(v)).toEqual([7]);
    await v.click(range(v, 30));
    expect(pressed(v)).toEqual([30]);
    expect(text(find(v, "[data-range]"))).toBe("October 27 to November 25 · Read-only");
    expect(stat(v, "rate")).toBe("82%");
    await v.click(range(v, 7));
    expect(v.toolCalls().map(({ name, arguments: sent }) => [name, sent])).toEqual([["show_adherence", { days: 30 }], ["show_adherence", { days: 7 }]]);
    expect(v.modelContext()).toEqual([]);
  });

  it("selects no range button for dates the person named, and shows the years", async () => {
    const { v } = await mount("custom");
    expect(text(find(v, "[data-range]"))).toBe("December 1, 2025 to January 31, 2026 · Read-only");
    expect(pressed(v)).toEqual([]);
    expect(find(v, "[data-period-split]")).toBeNull();
  });

  it.each<[FixtureAdherenceId, string, number]>([["empty", "0", 0], ["unresolvedOnly", "6", 1]])("shows a dash, not 0%%, when nothing is resolved (%s)", async (id, unresolved, count) => {
    const { v } = await mount(id);
    expect([stat(v, "rate"), stat(v, "resolved"), stat(v, "unresolved")]).toEqual(["—", "0 / 0", unresolved]);
    expect(text(find(v, "[data-empty]"))).toBe(noticeText("adherence-view.empty"));
    expect(rows(v)).toHaveLength(count);
    expect(text(v.main())).not.toContain("0%");
  });

  it("shows eight Behaviors until Show all", async () => {
    const { v } = await mount("many");
    expect(rows(v)).toHaveLength(8);
    // Two Periods overlap, so no single label names the split.
    expect(text(find(v, "[data-period-split]"))).toContain("During Periods");
    expect(text(find(v, '[data-action="show-all"]'))).toBe("Show all (12)");
    await v.click(find(v, '[data-action="show-all"]'));
    expect(rows(v)).toHaveLength(12);
    await v.click(find(v, '[data-action="show-all"]'));
    expect(rows(v)).toHaveLength(8);
    expect(v.toolCalls()).toEqual([]);
  });

  it("works on a read-only grant and never asks to reconnect", async () => {
    const { v } = await mount("normal", { scopes: READ_ONLY_SCOPES });
    expect(find(v, "[data-reconnect]")).toBeNull();
    await v.click(range(v, 30));
    expect(pressed(v)).toEqual([30]);
  });

  it("keeps the range on screen when another does not load, and waits after a rate limit", async () => {
    const { v, server } = await mount("normal");
    server.failReads("service_unavailable");
    await v.click(range(v, 30));
    expect(text(find(v, '[role="alert"]'))).toBe(`Not loaded. ${noticeText("adherence-view.range-failed")}`);
    expect(pressed(v)).toEqual([7]);
    server.failReads("rate_limited");
    await v.click(range(v, 30));
    expect(text(find(v, '[role="alert"]'))).toBe("Not loaded. Too many requests for now. Try again in 1 second.");
    expect((range(v, 30) as HTMLButtonElement).disabled).toBe(true);
    server.failReads(null);
    await v.waitFor(() => !(range(v, 30) as HTMLButtonElement).disabled, "the wait to end");
    await v.click(range(v, 30));
    expect(pressed(v)).toEqual([30]);
  });

  it("says so when no result will come", async () => {
    const { v } = await mount("normal", { result: "cancelled" });
    expect(text(find(v, '[role="alert"]'))).toBe(noticeText("adherence-view.unavailable"));
  });

  it("shows hostile text as text and makes no request", async () => {
    const { v } = await mount("hostile");
    expect(v.main().querySelectorAll("img, script, style, b, iframe, link, object, embed, a")).toHaveLength(0);
    expect(text(v.main())).toContain("During <img src=x onerror=alert(1)>");
    expect(v.network).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.host.log.filter((entry) => entry.kind === "other")).toEqual([]);
  });

  it("is one self-contained file with no network or storage call", () => {
    const script = inlineScript(ADHERENCE_VIEW_HTML);
    const markup = ADHERENCE_VIEW_HTML.replace(script, "").replace(/<style[^>]*>[\s\S]*?<\/style>/g, "");
    expect(/https?:|\/\/|\s(?:src|href)\s*=/i.test(markup)).toBe(false);
    expect(/url\(|@import|@font-face/i.test(ADHERENCE_VIEW_HTML.replace(script, ""))).toBe(false);
    for (const pattern of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource/, /sendBeacon/, /localStorage/, /document\.cookie/, /\beval\s*\(/]) {
      expect(pattern.test(script), String(pattern)).toBe(false);
    }
  });
});
