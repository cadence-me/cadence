import { DataSettings } from "@/components/settings/DataSettings";
import type { SaveExport } from "@/components/export/ExportPanel";
import type { BehaviorLogImportFormAction } from "@/lib/types/behaviorlog-import-ui";
import type { BehaviorLogRestoreFormAction } from "@/lib/types/behaviorlog-restore-ui";
import { getLocalExportDownload } from "./local-export.service";
import { getLocalBehaviorLogImportPageData, previewLocalBehaviorLogImport, applyLocalBehaviorLogImport } from "./local-import.service";
import { getLocalBehaviorLogRestorePageData, previewLocalBehaviorLogRestore, applyLocalBehaviorLogRestore } from "./local-restore.service";
import { saveLocalExport } from "./local-files";
import { localCommand } from "./local-store";
import { localErrorMessage } from "./local-actions";

async function loadImport() {
  return getLocalBehaviorLogImportPageData(await localCommand("readProfile", {}));
}

async function loadRestore() {
  return getLocalBehaviorLogRestorePageData(await localCommand("readProfile", {}));
}

const save: SaveExport = async (format, options) => {
  try {
    const profile = await localCommand("readProfile", {});
    const payload = await getLocalExportDownload(profile, format, options);
    return await saveLocalExport(payload) ? `Saved ${payload.filename}.` : "Save cancelled. No file was written.";
  } catch (failure) {
    throw new Error(localErrorMessage(failure));
  }
};

export function LocalDataSettings({ timezone, onChanged }: { timezone: string; onChanged?: () => void }) {
  const importAction: BehaviorLogImportFormAction = async (previous, form) => {
    try {
      const profile = await localCommand("readProfile", {});
      const intent = form.get("intent");
      const result = intent === "preview" ? await previewLocalBehaviorLogImport(profile, form)
        : intent === "apply" ? await applyLocalBehaviorLogImport(profile, form)
        : { ...previous, status: "error" as const, message: "Choose an import action." };
      if (result.status === "applied") onChanged?.();
      return result;
    } catch (failure) { return { ...previous, status: "error", message: localErrorMessage(failure) }; }
  };
  const restoreAction: BehaviorLogRestoreFormAction = async (previous, form) => {
    try {
      const profile = await localCommand("readProfile", {});
      const intent = form.get("intent");
      const result = intent === "restore_preview" ? await previewLocalBehaviorLogRestore(profile, form)
        : intent === "restore_apply" ? await applyLocalBehaviorLogRestore(profile, form)
        : { ...previous, status: "error" as const, message: "Choose a restore action." };
      if (result.status === "applied") onChanged?.();
      return result;
    } catch (failure) { return { ...previous, status: "error", message: localErrorMessage(failure) }; }
  };
  return <DataSettings timezone={timezone} save={save} loadImport={loadImport} loadRestore={loadRestore}
    importAction={importAction} restoreAction={restoreAction} />;
}
