// Notices come from the notices library: each view's bundle carries its catalog files and
// the catalog's own formatter, never words written here. `@cadence/core/notices` is not
// imported because it would bundle every catalog.
import { formatNoticeTemplate, type NoticeParams } from "../../core/src/notices/format";

/** A notice ready to show. An error notice may have a short label ("Not changed"). */
export type ViewNotice = Readonly<{ id: string; label: string | null; text: string }>;

type Entry = Readonly<{ text: string; label?: string }>;

export function words<const Notices extends Readonly<Record<string, Entry>>>(catalog: Readonly<{ notices: Notices }>) {
  type Id = keyof Notices & string;
  const text = (id: Id, params?: NoticeParams): string => formatNoticeTemplate(catalog.notices[id]!.text, params);
  const alert = (id: Id, params?: NoticeParams): ViewNotice => ({ id, label: catalog.notices[id]!.label ?? null, text: text(id, params) });
  return { text, alert };
}
