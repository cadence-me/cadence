// Ticket 435: the "Cadence Behavior preview" MCP Apps view. Every test drives the shipped
// bundle (lib/mcp/apps/behavior-preview-view-html.ts) through a mock MCP Apps host, with no
// network.
import { afterEach, describe, expect, it } from "vitest";

import { BEHAVIOR_PREVIEW_VIEW_HTML } from "@/lib/mcp/apps/behavior-preview-view-html";
import { noticeText } from "@cadence/core/notices";
import { FIXTURE_PROPOSALS, HOSTILE_NOTE_TEXT, type FixtureProposal } from "@/packages/mcp-views/src/fixtures";
import { READ_ONLY_SCOPES } from "@/packages/mcp-views/src/mock-host";
import { createPreviewServer, type MockPreviewServer } from "@/packages/mcp-views/src/mock-servers";
import { inlineScript, mountView, type MountedView, type MountOptions } from "./helpers/view-harness";

let mounted: MountedView | null = null;
async function mount(proposal: FixtureProposal, options: Omit<MountOptions, "server"> = {}, server = createPreviewServer(proposal)): Promise<{ v: MountedView; server: MockPreviewServer }> {
  mounted = await mountView(BEHAVIOR_PREVIEW_VIEW_HTML, { ...options, server });
  return { v: mounted, server };
}
afterEach(() => { mounted?.close(); mounted = null; });

const text = (element: Element | null | undefined) => element?.textContent ?? null;
const heading = (v: MountedView) => text(v.main().querySelector("h1"));
const button = (v: MountedView, name: string) => v.main().querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
const input = (v: MountedView, name: string) => v.main().querySelector<HTMLInputElement>(`input[name="${name}"]`);
const day = (v: MountedView, name: string) => v.main().querySelector<HTMLButtonElement>(`[data-day="${name}"]`);
const alert = (v: MountedView) => text(v.main().querySelector('[role="alert"]'));
const status = (v: MountedView) => text(v.main().querySelector("[data-saved]"));
const detail = (v: MountedView, field: string) => text(v.main().querySelector(`[data-field="${field}"] dd`));
const type = (v: MountedView, name: string, value: string) => v.type(input(v, name) as unknown as HTMLTextAreaElement, value);
const KEY = /^view-[0-9a-f]{32}$/;

describe("Cadence Behavior preview: a new Behavior", () => {
  it("shows the proposal in plain words with its steps", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.normal());
    expect(heading(v)).toBe("Morning skincare");
    expect(detail(v, "schedule")).toBe("Daily, 7:30 AM");
    expect(detail(v, "length")).toBe("15 min");
    expect([...v.main().querySelectorAll("ol li")].map(text)).toEqual(["1. CleanserFollows parent", "2. Vitamin C serumFollows parent", "3. SunscreenFollows parent"]);
    expect(text(button(v, "save"))).toBe("Create Behavior");
    expect(input(v, "opportunity")).toBeNull();
    expect(v.toolCalls()).toEqual([]);
    expect(v.errors).toEqual([]);
  });

  it("creates it with one click, says so, and leaves nothing to press again", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.normal());
    await v.click(button(v, "save"));
    expect(v.toolCalls()).toEqual([{ name: "create_behavior", outcome: "ok", arguments: { ...FIXTURE_PROPOSALS.normal().create, idempotency_key: expect.stringMatching(KEY) } }]);
    expect(server.created()).toEqual(["Morning skincare"]);
    expect(status(v)).toBe(noticeText("behavior-preview.created"));
    expect(v.main().querySelectorAll("button, input")).toHaveLength(0);
    expect(v.modelContext()).toEqual(["Morning skincare: Behavior created (confirmed by the person in the Cadence Behavior preview). Do not create it again."]);
  });

  it("checks an edit before it can be saved, then saves what is shown", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.normal());
    await type(v, "title", "Evening skincare");
    await type(v, "time", "21:15");
    // Create Behavior would save the old words, so it is not offered.
    expect(button(v, "save")).toBeNull();
    await v.click(button(v, "update-preview"));
    expect(heading(v)).toBe("Evening skincare");
    expect(detail(v, "schedule")).toBe("Daily, 9:15 PM");
    await v.click(button(v, "save"));
    expect(v.toolCalls().map((call) => call.name)).toEqual(["preview_behavior", "create_behavior"]);
    expect(v.toolCalls("create_behavior")[0]!.arguments).toMatchObject({
      title: "Evening skincare", default_duration_minutes: 15, sub_behaviors: [{ title: "Cleanser" }, { title: "Vitamin C serum" }, { title: "Sunscreen" }],
      schedules: [{ recurrence: { frequency: "daily", interval: 1 }, time_entries: [{ kind: "exact", start_time: "21:15" }] }],
    });
  });

  it("keeps what the person types while an edit is being checked", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.normal());
    await type(v, "title", "Evening skincare");
    const update = button(v, "update-preview")!;
    const title = input(v, "title")!;
    // Both events arrive before the host answers.
    update.click();
    title.value = "Night skincare";
    title.dispatchEvent(new v.window.Event("input", { bubbles: true }));
    await v.waitFor(() => heading(v) === "Evening skincare", "the first check");
    await v.settle();
    expect(input(v, "title")!.value).toBe("Night skincare");
    expect(button(v, "save")).toBeNull();
    await v.click(button(v, "update-preview"));
    expect(heading(v)).toBe("Night skincare");
    expect(button(v, "save")).not.toBeNull();
  });

  it("edits weekdays and the opportunity setting, and undoes every edit", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.weekly());
    expect(day(v, "monday")!.getAttribute("aria-pressed")).toBe("true");
    await v.click(day(v, "monday"));
    await v.click(day(v, "sunday"));
    await v.click(input(v, "opportunity"));
    await v.click(button(v, "update-preview"));
    expect(detail(v, "schedule")).toBe("Weekly on Wednesday, Friday, Sunday, 6:00 PM");
    expect(v.toolCalls("preview_behavior")[0]!.arguments).toMatchObject({ create: { is_opportunity: true, schedules: [{ recurrence: { days_of_week: ["wednesday", "friday", "sunday"] } }] } });
    await v.click(button(v, "undo-edits"));
    expect(detail(v, "schedule")).toBe("Weekly on Monday, Wednesday, Friday, 6:00 PM");
    expect(input(v, "opportunity")!.checked).toBe(false);
    expect(button(v, "undo-edits")).toBeNull();
  });

  it("offers no time or day control for a schedule with two times", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.twoTimes());
    expect(input(v, "time")).toBeNull();
    expect(day(v, "monday")).toBeNull();
    expect(input(v, "title")).not.toBeNull();
  });

  it("keeps the entries when an edit is refused or cannot be checked, and saves nothing", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.weekly());
    for (const name of ["monday", "wednesday", "friday"]) await v.click(day(v, name));
    await v.click(button(v, "update-preview"));
    expect(alert(v)).toBe(`Not updated. ${noticeText("behavior-preview.edit-refused")}`);
    expect(day(v, "friday")!.getAttribute("aria-pressed")).toBe("false");
    expect(button(v, "save")).toBeNull();
    server.failReads("service_unavailable");
    await v.click(day(v, "friday"));
    await v.click(button(v, "update-preview"));
    expect(alert(v)).toBe(`Not updated. ${noticeText("behavior-preview.edit-failed")}`);
    expect(server.created()).toEqual([]);
  });
});

describe("Cadence Behavior preview: one proposal creates one Behavior", () => {
  it("creates nothing new when the reply is lost and the person presses again", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.normal());
    server.loseNextReply();
    await v.click(button(v, "save"));
    expect(alert(v)).toBe(`Not changed. ${noticeText("day-view.not-saved")}`);
    await v.click(button(v, "save"));
    expect(status(v)).toBe(noticeText("behavior-preview.created"));
    expect(server.created()).toEqual(["Morning skincare"]);
  });

  it("creates nothing new when the conversation is opened again", async () => {
    const proposal = FIXTURE_PROPOSALS.normal();
    const server = createPreviewServer(proposal);
    // The client replays the stored tool result, so both mounts get the same proposal.
    const first = server.open();
    const replay = { ...server, open: () => structuredClone(first) };
    const { v } = await mount(proposal, {}, replay);
    await v.click(button(v, "save"));
    v.close();
    const again = (await mount(proposal, {}, replay)).v;
    await again.click(button(again, "save"));
    expect(server.created()).toEqual(["Morning skincare"]);
    again.close();
    // An edited copy of a used proposal is refused, not added.
    const edited = (await mount(proposal, {}, replay)).v;
    await type(edited, "title", "Another one");
    await edited.click(button(edited, "update-preview"));
    await edited.click(button(edited, "save"));
    expect(alert(edited)).toBe(`Not created. ${noticeText("behavior-preview.already-used")}`);
    expect(edited.main().querySelectorAll("button, input")).toHaveLength(0);
    expect(server.created()).toEqual(["Morning skincare"]);
  });
});

describe("Cadence Behavior preview: a change", () => {
  it("shows what each changed part was and saves with the displayed revision", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.update());
    expect(detail(v, "length")).toBe("45 minWas: 60 min");
    expect(text(button(v, "save"))).toBe("Save changes");
    await v.click(button(v, "save"));
    expect(v.toolCalls("update_behavior")[0]).toMatchObject({ outcome: "ok", arguments: { default_duration_minutes: 45, expected_revision: "r1", idempotency_key: expect.stringMatching(KEY) } });
    expect(server.stored()).toMatchObject({ title: "Gym", default_duration_minutes: 45 });
    expect(status(v)).toBe(noticeText("behavior-preview.updated"));
  });

  it("checks again after a conflict and saves only on a new click", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.update(), { writes: "conflict-once" });
    await v.click(button(v, "save"));
    expect(v.toolCalls().map((call) => `${call.name}:${call.outcome}`)).toEqual(["update_behavior:conflict", "preview_behavior:ok"]);
    expect(alert(v)).toBe(`Not changed. ${noticeText("day-view.conflict")}`);
    expect(heading(v)).toBe("Gym, renamed elsewhere");
    expect(server.stored()!.default_duration_minutes).toBe(60);
    await v.click(button(v, "save"));
    expect(v.toolCalls("update_behavior")[1]!.arguments).toMatchObject({ expected_revision: "r2" });
    expect(server.stored()!.default_duration_minutes).toBe(45);
  });

  it("says a change was saved when only its reply was lost", async () => {
    const { v, server } = await mount(FIXTURE_PROPOSALS.update());
    server.loseNextReply();
    await v.click(button(v, "save"));
    expect(status(v)).toBe(noticeText("behavior-preview.updated"));
    expect(alert(v)).toBeNull();
  });

  it("offers no Save when Cadence already holds the details", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.unchanged());
    expect(text(v.main().querySelector("[data-no-changes]"))).toBe(noticeText("behavior-preview.no-changes"));
    expect(button(v, "save")).toBeNull();
    await type(v, "title", "Gym session");
    await v.click(button(v, "update-preview"));
    expect(detail(v, "title")).toBe("Gym sessionWas: Gym");
    expect(button(v, "save")).not.toBeNull();
  });
});

describe("Cadence Behavior preview: read-only and offline", () => {
  it("needs cadence.behaviors.write, not the Occurrence scope", async () => {
    for (const scopes of [READ_ONLY_SCOPES, ["cadence.read", "cadence.occurrences.write"]]) {
      const { v } = await mount(FIXTURE_PROPOSALS.weekly(), { scopes });
      expect(text(v.main().querySelector("[data-reconnect]"))).toBe("Reconnect to allow changes");
      expect(v.main().querySelectorAll("button, input")).toHaveLength(0);
      expect(detail(v, "schedule")).toBe("Weekly on Monday, Wednesday, Friday, 6:00 PM");
      v.close();
    }
  });

  it("turns read-only when a save is refused for scope", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.normal(), { scopes: null, writes: "insufficient-scope" });
    await v.click(button(v, "save"));
    expect(text(v.main().querySelector("[data-reconnect]"))).toBe("Reconnect to allow changes");
  });

  it("says so when no preview will come", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.normal(), { result: "cancelled" });
    expect(alert(v)).toBe(noticeText("behavior-preview.unavailable"));
  });

  it("shows hostile text as text, never sends it to the model, and makes no request", async () => {
    const { v } = await mount(FIXTURE_PROPOSALS.hostile());
    expect(v.main().querySelectorAll("img, script, style, b, iframe, link, object, embed, a")).toHaveLength(0);
    expect(detail(v, "description")).toBe(HOSTILE_NOTE_TEXT);
    await v.click(button(v, "save"));
    expect(v.modelContext().join()).not.toContain("example.com");
    expect(v.network).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.host.log.filter((entry) => entry.kind === "other")).toEqual([]);
  });

  it("is one self-contained file with no network or storage call", () => {
    const script = inlineScript(BEHAVIOR_PREVIEW_VIEW_HTML);
    const markup = BEHAVIOR_PREVIEW_VIEW_HTML.replace(script, "").replace(/<style[^>]*>[\s\S]*?<\/style>/g, "");
    expect(/https?:|\/\/|\s(?:src|href)\s*=/i.test(markup)).toBe(false);
    expect(/url\(|@import|@font-face/i.test(BEHAVIOR_PREVIEW_VIEW_HTML.replace(script, ""))).toBe(false);
    for (const pattern of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource/, /sendBeacon/, /localStorage/, /document\.cookie/, /\beval\s*\(/]) {
      expect(pattern.test(script), String(pattern)).toBe(false);
    }
  });
});
