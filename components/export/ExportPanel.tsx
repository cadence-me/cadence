"use client";

import { useState } from "react";
import type { ExportDownloadFormat } from "@cadence/core/services/export-download";
import type { ExportOptions } from "@cadence/core/services/export-assembly";
import { SettingsRow } from "@/components/settings/SettingsSections";
import { EXPORT_RANGE_OPTIONS, ExportRangeSelector } from "./ExportRangeSelector";

export type SaveExport = (format: ExportDownloadFormat, options: ExportOptions) => Promise<string>;

const formats = {
  behaviorlog: "BehaviorLog (.behaviorlog.zip)",
  csv: "CSV (.csv)",
  json: "App JSON (.json)",
  jsonl: "JSONL (.jsonl)",
} satisfies Record<ExportDownloadFormat, string>;

export function ExportPanel({ save }: { save?: SaveExport }) {
  const [format, setFormat] = useState<ExportDownloadFormat>("behaviorlog");
  const [scope, setScope] = useState("All time");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  return (
    <SettingsRow title="Export data">
      <form id="export-data" className="grid min-w-0 max-w-xl gap-3 text-sm"
        method="get" action={save ? undefined : `/api/export/${format}`}
        onChange={(event) => {
          setError("");
          setStatus("");
          const data = new FormData(event.currentTarget);
          setScope([
            EXPORT_RANGE_OPTIONS.find(option => option.key === data.get("range"))?.label,
            data.has("include_archived") && "archived",
            data.has("include_notes") && "notes",
            data.has("include_time_tracking") && "time tracking",
          ].filter(Boolean).join(" · "));
        }}
        onSubmit={save ? async (event) => {
          event.preventDefault();
          if (busy) return;
          const data = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          setStatus("");
          try {
            setStatus(await save(format, {
              range: String(data.get("range")),
              includeArchived: data.has("include_archived"),
              includeNotes: data.has("include_notes"),
              includeTimeTracking: data.has("include_time_tracking"),
            }));
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "Could not save the file. Try again.");
          } finally { setBusy(false); }
        } : undefined}>
        <select aria-label="File format" value={format} disabled={busy}
          onChange={(event) => setFormat(event.target.value as ExportDownloadFormat)}
          className="product-select min-h-11 min-w-0 w-full border border-line bg-background pl-3 py-2 text-base">
          {Object.entries(formats).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <p className="text-muted-readable">
          {format === "behaviorlog" ? "Use this file to import or restore tracking data."
            : format === "json" ? "Includes saved locations. Cadence can only restore BehaviorLog files."
            : format === "csv" ? "Occurrence snapshots for spreadsheets." : "One record per line for scripts."}
          {format === "behaviorlog" || format === "json"
            ? " Includes past titles, descriptions, schedules and reminder settings, even with notes off." : null}
        </p>
        <details>
          <summary className="product-disclosure-trigger flex min-h-11 w-fit flex-wrap items-center gap-2">
            <span aria-hidden="true" className="product-disclosure-indicator" />
            Export options <span className="text-muted-readable">{scope}</span>
          </summary>
          <fieldset disabled={busy} className="grid min-w-0 gap-2 pb-3">
            <ExportRangeSelector selectedRangeKey="all" />
            {[
              ["include_archived", "Include archived behaviors"],
              ["include_notes", "Include notes"],
              ["include_time_tracking", "Include time tracking (exact timestamps)"],
            ].map(([name, label]) => (
              <label key={name} className="flex min-h-11 w-fit items-center gap-3">
                <input type="checkbox" name={name} value="1" className="h-5 w-5 accent-foreground" />
                {label}
              </label>
            ))}
          </fieldset>
        </details>
        <button type="submit" disabled={busy} className="product-action product-action-primary min-h-11 w-fit">
          {busy ? "Saving…" : "Download"}
        </button>
        {status && <p role="status">{status}</p>}
        {error && <p role="alert" className="text-accent">{error}</p>}
      </form>
    </SettingsRow>
  );
}
