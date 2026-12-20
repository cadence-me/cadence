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
    <DataRow title="Import data" id="behaviorlog-import" load={loadImport} action={importAction}>
      {(data, submit) => <BehaviorLogImportPanel timezone={timezone} recentRuns={data.recentRuns}
        allowNativeReminderConversion={!save} action={submit} />}
    </DataRow>
    <DataRow title="Restore data" id="behaviorlog-restore" load={loadRestore} action={restoreAction}>
      {(data, submit) => <BehaviorLogRestorePanel timezone={timezone} recentRuns={data.recentRuns}
        allowNativeReminderConversion={!save} action={submit} />}
    </DataRow>
  </>;
}

type FormAction<S> = (previous: S, form: FormData) => Promise<S>;

function DataRow<T, S>({ title, id, load, action, children }: {
  title: string; id: string; load: () => Promise<T>; action: FormAction<S>;
  children: (data: T, submit: FormAction<S>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const [history, setHistory] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  // Refresh the ledger without replacing the form or losing its accepted preview.
  const submit: FormAction<S> = async (previous, form) => {
    const result = await action(previous, form);
    setFailed(false);
    setRevision(value => value + 1);
    return result;
  };

  useEffect(() => {
    if (!open || failed) return;
    let active = true;
    void load().then((data) => { if (active) setHistory(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, revision, failed, load]);

  return (
    <SettingsRow title={title} onOpen={show}>
      <section id={id} aria-label={title} className="min-w-0">
        {history && children(history, submit)}
        {failed ? (
          <Notice id="export.history-error" action={<button type="button"
            className="product-action product-action-secondary min-h-11" onClick={() => setFailed(false)}>Try again</button>} />
        ) : open && !history ? <Notice id="export.history-loading" announce="status" /> : null}
      </section>
    </SettingsRow>
  );
}
