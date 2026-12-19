"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SettingsRow } from "./SettingsSections";
import { Notice } from "@/components/feedback/Notice";
import { ExportPanel, type SaveExport } from "@/components/export/ExportPanel";
import { BehaviorLogImportPanel } from "@/components/export/BehaviorLogImportPanel";
import { BehaviorLogRestorePanel } from "@/components/export/BehaviorLogRestorePanel";
import type { BehaviorLogImportFormAction, BehaviorLogImportPageData } from "@/lib/types/behaviorlog-import-ui";
import type { BehaviorLogRestoreFormAction, BehaviorLogRestorePageData } from "@/lib/types/behaviorlog-restore-ui";

type Props = {
  timezone: string;
  save?: SaveExport;
  importAction: BehaviorLogImportFormAction;
  restoreAction: BehaviorLogRestoreFormAction;
  loadImport: () => Promise<BehaviorLogImportPageData>;
  loadRestore: () => Promise<BehaviorLogRestorePageData>;
};

export function DataSettings({ timezone, save, importAction, restoreAction, loadImport, loadRestore }: Props) {
  return <>
    <ExportPanel save={save} />
    <DataRow title="Import data" id="behaviorlog-import" load={loadImport}>
      {(data) => <BehaviorLogImportPanel timezone={timezone} recentRuns={data.recentRuns}
        allowNativeReminderConversion={!save} action={importAction} />}
    </DataRow>
    <DataRow title="Restore data" id="behaviorlog-restore" load={loadRestore}>
      {(data) => <BehaviorLogRestorePanel timezone={timezone} recentRuns={data.recentRuns}
        allowNativeReminderConversion={!save} action={restoreAction} />}
    </DataRow>
  </>;
}

function DataRow<T>({ title, id, load, children }: {
  title: string; id: string; load: () => Promise<T>; children: (data: T) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const [history, setHistory] = useState<T>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || history || failed) return;
    let active = true;
    void load().then((data) => { if (active) setHistory(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, history, failed, load]);

  return (
    <SettingsRow title={title} onOpen={show}>
      <section id={id} aria-label={title} className="min-w-0">
        {history ? children(history) : failed ? (
          <Notice id="export.history-error" action={<button type="button"
            className="product-action product-action-secondary min-h-11" onClick={() => setFailed(false)}>Try again</button>} />
        ) : open ? <Notice id="export.history-loading" announce="status" /> : null}
      </section>
    </SettingsRow>
  );
}
