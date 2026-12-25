// Ticket 437: the "Cadence day" view v2. Every test drives the shipped bundle through a mock
// host. The rows, notes and refusals v2 shares with v1 are tested in mcp-day-view.dom.test.ts.
import { afterEach, describe, expect, it } from "vitest";

import { DAY_VIEW_V2_HTML } from "@/lib/mcp/apps/day-v2-view-html";
import { FIXTURE_DAYS } from "@/packages/mcp-views/src/fixtures";
import { READ_ONLY_SCOPES } from "@/packages/mcp-views/src/mock-host";
import { inlineScript, mountDayV2View, type MountedDayV2View } from "./helpers/view-harness";

let view: MountedDayV2View | null = null;
const mount = async (options: Partial<Parameters<typeof mountDayV2View>[0]> = {}) =>
  (view = await mountDayV2View({ day: FIXTURE_DAYS.controls(), ...options }));
afterEach(() => { view?.close(); view = null; });

const text = (element: Element | null | undefined) => element?.textContent ?? null;
const button = (root: ParentNode, name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
const time = (v: MountedDayV2View, title: string) => text(v.row(title).querySelector(".time"));
const choices = (v: MountedDayV2View) => [...v.main().querySelectorAll("[data-move-to]")].map(text);
const choose = (v: MountedDayV2View, at: string) => v.click(v.main().querySelector(`[data-move-to="${at}"]`));
const alert = (v: MountedDayV2View) => text(v.main().querySelector('[role="alert"]'));
const dayNote = (v: MountedDayV2View) => v.main().querySelector("[data-day-note]")!;
const setTime = async (v: MountedDayV2View, input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new (v.document.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
  await v.settle();
};
const KEY = /^view-[0-9a-f]{32}$/;

describe("Cadence day view v2: the day note", () => {
  it("edits the note in place with its revision, and never sends the text to the model", async () => {
    const v = await mount();
    expect(text(button(dayNote(v), "day-note"))).toBe("Edit day note");
    expect(dayNote(v).querySelector("textarea")).toBeNull();
    await v.click(button(dayNote(v), "day-note"));
    const field = dayNote(v).querySelector("textarea")!;
    expect(field.value).toBe("Flight home lands at 6. Keep the evening light.");
    expect(v.document.activeElement).toBe(field);
    await v.type(field, "Flight moved. SECRET-DAY-TEXT");
    await v.click(button(dayNote(v), "save-note"));
    expect(v.toolCalls("update_day_note")[0]?.arguments).toEqual({ local_date: "2026-11-25", note: "Flight moved. SECRET-DAY-TEXT",
      expected_revision: "r1-day", idempotency_key: expect.stringMatching(KEY) });
    expect(text(dayNote(v).querySelector(".user-text"))).toBe("Flight moved. SECRET-DAY-TEXT");
    expect(text(dayNote(v).querySelector("[data-note-saved]"))).toBe("Note saved.");
    expect(v.modelContext()).toEqual(["Day note for 2026-11-25 saved (by the person in the Cadence day view)"]);
  });

  it("keeps the draft beside the saved note when it changed somewhere else", async () => {
    const v = await mount({ writes: "conflict-once" });
    await v.click(button(dayNote(v), "day-note"));
    await v.type(dayNote(v).querySelector("textarea")!, "Mine");
    await v.click(button(dayNote(v), "save-note"));
    expect(alert(v)).toContain("This changed somewhere else.");
    expect(text(dayNote(v).querySelector("[data-note-current] .note"))).toBe("Changed on another device.");
    expect(dayNote(v).querySelector("textarea")!.value).toBe("Mine");
    expect(v.toolCalls("update_day_note")).toHaveLength(1);
    // Saving again is made knowing what is saved now.
    await v.click(button(dayNote(v), "save-note"));
    expect(v.host.day().day_note).toBe("Mine");
  });

  it("adds a first note, but does not overwrite one written somewhere else since the day was read", async () => {
    const v = await mount({ day: FIXTURE_DAYS.empty() });
    expect(text(button(dayNote(v), "day-note"))).toBe("Add day note");
    await v.click(button(dayNote(v), "day-note"));
    await v.type(dayNote(v).querySelector("textarea")!, "First");
    v.host.changeDayNoteElsewhere("From the phone");
    await v.click(button(dayNote(v), "save-note"));
    expect(v.toolCalls("update_day_note")).toHaveLength(0);
    expect(text(dayNote(v).querySelector("[data-note-current] .note"))).toBe("From the phone");
    await v.click(button(dayNote(v), "save-note"));
    expect(v.toolCalls("update_day_note")[0]?.arguments).toMatchObject({ note: "First", expected_revision: "r2-day" });
    expect(v.host.day().day_note).toBe("First");
  });

  it("sends no first note when the day cannot be read again", async () => {
    const v = await mount({ day: FIXTURE_DAYS.empty() });
    await v.click(button(dayNote(v), "day-note"));
    await v.type(dayNote(v).querySelector("textarea")!, "First");
    v.host.failReads("internal_error");
    await v.click(button(dayNote(v), "save-note"));
    expect(v.toolCalls("update_day_note")).toHaveLength(0);
    expect(alert(v)).toContain("Cadence could not save that.");
    expect(dayNote(v).querySelector("textarea")!.value).toBe("First");
  });
});

describe("Cadence day view v2: Move for today", () => {
  it("asks for free times only when Move opens, moves the item and undoes it", async () => {
    const v = await mount();
    expect(v.toolCalls()).toEqual([]);
    await v.click(button(v.row("Strength"), "move"));
    expect(v.toolCalls("show_day")[0]?.arguments).toEqual({ date: "2026-11-25", move_options_for: v.host.day().occurrences.find((row) => row.behavior_title === "Strength")!.id });
    expect(text(v.main().querySelector("[data-move-panel] .facts"))).toBe("Move for today only (schedule stays 6:00 PM). Free in Cadence; calendar events are not checked.");
    expect(choices(v)).toEqual(["12:30 PM", "5:15 PM", "7:00 PM"]);
    expect(button(v.main().querySelector("[data-move-panel]")!, "undo-move")).toBeNull();

    await choose(v, "17:15");
    expect(v.toolCalls("move_occurrence_for_day")[0]?.arguments).toEqual({ occurrence_id: expect.any(String), start_time: "17:15",
      expected_revision: "r1-5", idempotency_key: expect.stringMatching(KEY) });
    expect(time(v, "Strength")).toBe("5:15 PM");
    expect(text(v.row("Strength").querySelector("[data-facts]"))).toBe("Moved from 6:00 PM");
    // The server's label is now the new time; the schedule's own time comes from the move.
    expect(text(v.main().querySelector("[data-move-panel] .facts"))).toContain("schedule stays 6:00 PM");
    // The panel stays open with new times, and now offers Undo.
    expect(choices(v)).toEqual(["12:30 PM", "7:00 PM"]);
    await v.click(button(v.row("Strength"), "undo-move"));
    expect(v.toolCalls("revert_occurrence_move")[0]?.arguments).toMatchObject({ expected_revision: expect.not.stringMatching("r1-5"), idempotency_key: expect.stringMatching(KEY) });
    expect(time(v, "Strength")).toBe("6:00 PM");
    expect(v.modelContext()).toEqual(["Strength: moved to 5:15 PM for today only (by the person in the Cadence day view)",
      "Strength: latest move undone (by the person in the Cadence day view)"]);
  });

  it("offers Move on Unresolved top-level items only, and one panel at a time", async () => {
    const v = await mount();
    expect(button(v.row("Vitamins"), "move")).toBeNull();
    await v.click(button(v.row("Skin routine"), "steps"));
    expect(button(v.row("Moisturizer"), "move")).toBeNull();
    await v.click(button(v.row("Stretch"), "move"));
    await v.click(button(v.row("Strength"), "move"));
    expect(v.main().querySelectorAll("[data-move-panel]")).toHaveLength(1);
    await v.click(button(v.row("Strength"), "move"));
    expect(v.main().querySelector("[data-move-panel]")).toBeNull();
    // Closed, so the next re-read asks for no times.
    await v.click(button(v.row("Strength"), "completed"));
    expect(v.toolCalls("show_day").at(-1)?.arguments).toEqual({ date: "2026-11-25" });
  });

  it("says why a rule refused the move, changes nothing and offers new times", async () => {
    const v = await mount();
    await v.click(button(v.row("Strength"), "move"));
    v.host.takeTime("17:15");
    await choose(v, "17:15");
    expect(alert(v)).toBe("Not changed. Something else is already at that time.");
    expect(time(v, "Strength")).toBe("6:00 PM");
    expect(choices(v)).toEqual(["12:30 PM", "7:00 PM"]);
    expect(v.toolCalls("move_occurrence_for_day")).toHaveLength(1);
    expect(v.modelContext()).toEqual([]);
  });

  it("never treats a refusal for a changed item as saved", async () => {
    const v = await mount({ writes: "conflict-once" });
    await v.click(button(v.row("Strength"), "move"));
    await choose(v, "12:30");
    expect(alert(v)).toContain("Not changed. This changed on another device.");
    expect(v.host.day().occurrences.find((row) => row.behavior_title === "Strength")!.move).toBeNull();
    expect(v.modelContext()).toEqual([]);
  });

  it("says when nothing is free, still offers Undo, and says when times did not load", async () => {
    const v = await mount({ freeTimes: [] });
    await v.click(button(v.row("Stretch"), "move"));
    expect(text(v.main().querySelector("[data-move-panel] .facts"))).toBe("No free time left today.");
    expect(button(v.row("Stretch"), "undo-move")).not.toBeNull();
    v.host.failReads("internal_error");
    await v.click(button(v.row("Strength"), "move"));
    expect(alert(v)).toContain("Free times did not load.");
    expect(v.row("Strength").querySelector("[data-move-panel]")).toBeNull();
  });
});

describe("Cadence day view v2: opportunities", () => {
  const open = async (v: MountedDayV2View) => { await v.click(button(v.main(), "opportunities")); return v.main().querySelector("[data-opportunities]")!; };

  it("adds one at a time the person types, closes the drawer and returns focus", async () => {
    const v = await mount();
    const drawer = await open(v);
    expect([...drawer.querySelectorAll("li .title")].map(text)).toEqual(["Call Mom", "Mobility walk", "Tidy the desk"]);
    const item = drawer.querySelectorAll("li")[1]!;
    expect(button(item, "add")!.disabled).toBe(true);
    await setTime(v, item.querySelector("input")!, "19:30");
    await v.click(button(item, "add"));
    expect(v.toolCalls("add_opportunity_occurrence")[0]?.arguments).toEqual({ behavior_id: "00000000-0000-4000-8000-000000000801", start_time: "19:30", idempotency_key: expect.stringMatching(KEY) });
    expect(time(v, "Mobility walk")).toBe("7:30 PM");
    expect(drawer.querySelector("ul")).toBeNull();
    expect(v.document.activeElement).toBe(button(drawer, "opportunities"));
    expect(v.modelContext()).toEqual(["Mobility walk: added to today at 7:30 PM (by the person in the Cadence day view)"]);
  });

  it("logs one as done now", async () => {
    const v = await mount();
    await v.click(button((await open(v)).querySelector("li")!, "done-now"));
    expect(v.toolCalls("add_opportunity_occurrence")[0]?.arguments).toEqual({ behavior_id: "00000000-0000-4000-8000-000000000800", mark_completed: true, idempotency_key: expect.stringMatching(KEY) });
    expect(v.row("Call Mom").dataset.status).toBe("completed");
  });

  it("removes an added item with its revision, and offers Remove on no other row", async () => {
    const v = await mount();
    expect(v.main().querySelectorAll('[data-action="remove"]')).toHaveLength(1);
    await v.click(button(v.row("Water the plants"), "remove"));
    expect(v.toolCalls("remove_opportunity_occurrence")[0]?.arguments).toMatchObject({ expected_revision: "r1-31", idempotency_key: expect.stringMatching(KEY) });
    expect(text(v.main())).not.toContain("Water the plants");
  });

  it("keeps the item when Cadence refuses the removal, and says why", async () => {
    const v = await mount({ writes: "conflict-once" });
    await v.click(button(v.row("Water the plants"), "remove"));
    expect(alert(v)).toBe("Not changed. Water the plants changed since it was read. Look at it again before removing it.");
    expect(v.row("Water the plants")).toBeTruthy();
  });

  it("shows no footer without opportunities", async () => {
    expect((await mount({ day: FIXTURE_DAYS.normal() })).main().querySelector("[data-opportunities]")).toBeNull();
  });
});

describe("Cadence day view v2: read-only, retries and safety", () => {
  it("shows the day note and rows without any control on a read-only grant", async () => {
    const v = await mount({ scopes: READ_ONLY_SCOPES });
    expect(text(v.main().querySelector("[data-reconnect]"))).toBe("Reconnect to allow changes");
    expect(text(dayNote(v).querySelector(".user-text"))).toContain("Flight home");
    expect([...v.main().querySelectorAll("button")].map((entry) => entry.dataset.action)).toEqual(["steps"]);
  });

  it("retries a lost move with the same key", async () => {
    const v = await mount({ writes: "uncoded-error" });
    await v.click(button(v.row("Strength"), "move"));
    await choose(v, "12:30");
    expect(alert(v)).toContain("Cadence could not save that.");
    await choose(v, "12:30");
    const keys = v.toolCalls("move_occurrence_for_day").map((call) => call.arguments.idempotency_key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("shows hostile text as text and makes no request", async () => {
    const v = await mount({ day: FIXTURE_DAYS.hostile() });
    await v.click(button(v.main(), "opportunities"));
    await v.click(button(dayNote(v), "day-note"));
    expect(v.main().querySelector("img, script, style, iframe")).toBeNull();
    expect(text(v.main().querySelector("[data-opportunities]"))).toContain("<img src=x onerror=alert(1)>");
    expect(text(v.main().querySelector("[data-opportunities]"))).toContain("More opportunities are in Cadence.");
    expect(v.network).toEqual([]);
    expect(v.errors).toEqual([]);
  });

  it("is one self-contained file with no network or storage call", () => {
    const script = inlineScript(DAY_VIEW_V2_HTML);
    for (const pattern of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource/, /sendBeacon/, /\bimport\s*\(/, /localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /\beval\s*\(/]) {
      expect(pattern.test(script), String(pattern)).toBe(false);
    }
    expect(/\s(?:src|href)\s*=|https?:/i.test(DAY_VIEW_V2_HTML.replace(script, "").replace(/<style[^>]*>[\s\S]*?<\/style>/g, ""))).toBe(false);
  });
});
