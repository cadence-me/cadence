// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ExportPanel } from "../components/export/ExportPanel";
import { revealSettingsTarget } from "../components/settings/SettingsSections";
import { DataSettings } from "../components/settings/DataSettings";

describe("Account and data", () => {
  it("downloads the current options without an intermediate submission", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(() => root.render(<ExportPanel />));
    const form = host.querySelector("form")!;
    expect(form.getAttribute("action")).toBe("/api/export/behaviorlog");
    expect(Object.fromEntries(new FormData(form))).toEqual({ range: "all" });
    expect(form.textContent).toContain("past titles");
    const format = form.querySelector("select")!;
    for (const value of ["json", "jsonl", "csv", "behaviorlog"]) {
      format.value = value;
      await act(() => { format.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(form.getAttribute("action")).toBe("/api/export/" + value);
    }
    for (const input of form.querySelectorAll("input")) {
      await act(() => input.click());
      expect(new FormData(form).get(input.name)).toBe(input.value);
    }
    expect(form.querySelector("summary")?.textContent).toContain("All time · archived · notes · time tracking");
    await act(() => root.unmount());
  });

  it("reads only the opened history and keeps the selected form when collapsed", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const loadImport = vi.fn(async () => ({ recentRuns: [] }));
    const loadRestore = vi.fn(async () => ({ recentRuns: [] }));
    await act(() => root.render(<DataSettings timezone="UTC" loadImport={loadImport} loadRestore={loadRestore}
      importAction={async state => state} restoreAction={async state => state} />));
    expect(loadImport).not.toHaveBeenCalled();
    const row = host.querySelector("#behaviorlog-import")!.closest("details")!;
    revealSettingsTarget(host.querySelector<HTMLElement>("#behaviorlog-import")!)();
    expect(row.open).toBe(true);
    for (const open of [true, false, true]) {
      await act(async () => { row.open = open; row.dispatchEvent(new Event("toggle")); });
      expect(row.querySelector('input[type="file"]')).toBeTruthy();
    }
    expect(loadImport).toHaveBeenCalledOnce();
    expect(loadRestore).not.toHaveBeenCalled();
    await act(() => root.unmount());
  });

  it.each(["import", "restore"])("refreshes recent %s runs after each submission without replacing the form", async mode => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const runs: string[] = [];
    const started = "2026-12-19T12:00:00Z";
    const loadImport = vi.fn(async () => ({ recentRuns: runs.map(id => ({
      id, import_mode: "merge_preview" as const, status: "failed" as const,
      started_at: started, completed_at: null, failure_message: id,
    })) }));
    const loadRestore = vi.fn(async () => ({ recentRuns: runs.map(id => ({
      id, mode: "restore_preview", status: "failed", startedAt: started, completedAt: null, failureMessage: id,
    })) }));
    const action = async <S,>(state: S) => {
      runs.push("Attempt " + (runs.length + 1));
      return state;
    };
    try {
      await act(() => root.render(<DataSettings timezone="UTC" loadImport={loadImport} loadRestore={loadRestore}
        importAction={action} restoreAction={action} />));
      const panel = host.querySelector("#behaviorlog-" + mode)!;
      const row = panel.closest("details")!;
      await act(async () => { row.open = true; row.dispatchEvent(new Event("toggle")); });
      const form = panel.querySelector("form")!;
      for (let i = 0; i < 2; i++) {
        await act(async () => form.requestSubmit());
        expect(panel.querySelector("form")).toBe(form);
        expect(panel.textContent).toContain("Attempt 1");
      }
      expect(panel.textContent).toContain("Attempt 2");
      expect(mode === "import" ? loadRestore : loadImport).not.toHaveBeenCalled();
    } finally {
      await act(() => root.unmount());
      host.remove();
    }
  });
});
