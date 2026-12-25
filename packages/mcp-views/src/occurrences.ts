/**
 * The rows a day is made of, and the writes a row sends. The Day and Needs decision views
 * share them. Grouping, order and progress are the server's.
 */
import type { DayOccurrence, DayParentGroup, OccurrenceStatus, ResolvedStatus } from "./contract";
import type { Write } from "./model";
import { STATUS_LABELS } from "./strings";

export type Row =
  | Readonly<{ kind: "occurrence"; at: string; occurrence: DayOccurrence }>
  | Readonly<{ kind: "group"; at: string; group: DayParentGroup; children: readonly DayOccurrence[] }>;

type DayRows = Readonly<{ occurrences: readonly DayOccurrence[]; parent_groups: readonly DayParentGroup[] }>;

/**
 * Top-level rows: the parent slots, plus each Occurrence that belongs to no slot, in the
 * contract's order. A sub-behavior Occurrence renders once, inside its slot.
 */
export function rows(day: DayRows): Row[] {
  const byId = new Map(day.occurrences.map((occurrence) => [occurrence.id, occurrence]));
  const grouped = new Set(day.parent_groups.flatMap((group) => group.occurrence_ids));
  const list: Row[] = [
    ...day.parent_groups.map((group): Row => ({
      kind: "group",
      at: group.slot_key,
      group,
      children: group.occurrence_ids.flatMap((id) => byId.get(id) ?? []),
    })),
    ...day.occurrences
      .filter((occurrence) => !grouped.has(occurrence.id))
      .map((occurrence): Row => ({ kind: "occurrence", at: occurrence.effective_start_at, occurrence })),
  ];
  // Both values are server instants. Groups come first on a tie.
  return list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.kind === b.kind ? 0 : a.kind === "group" ? -1 : 1));
}

/** `slot_key` is the slot's instant, so the key is unique across days. */
export function groupKey(group: DayParentGroup): string {
  return `${group.parent_behavior_id}/${group.slot_key}`;
}

/** Clicking the status a row already has returns it to Unresolved. */
export function statusAfterClick(occurrence: DayOccurrence, clicked: ResolvedStatus): OccurrenceStatus {
  return occurrence.status === clicked ? "unresolved" : clicked;
}

export function statusWrite(occurrence: DayOccurrence, status: OccurrenceStatus, viewName: string): Write {
  return {
    tool: "set_occurrence_status",
    args: { occurrence_id: occurrence.id, status, expected_status: occurrence.status },
    contextLine: `${occurrence.behavior_title}: ${STATUS_LABELS[status]} (set by the person in the ${viewName})`,
  };
}

/** Names every displayed step, so a step the view does not show never changes. */
export function slotWrite(group: DayParentGroup, children: readonly DayOccurrence[], status: ResolvedStatus, viewName: string): Write {
  return {
    tool: "set_parent_occurrence_status",
    args: {
      parent_behavior_id: group.parent_behavior_id,
      status,
      occurrence_ids: [...group.occurrence_ids],
      expected_statuses: children.map((child) => ({ occurrence_id: child.id, status: child.status })),
    },
    contextLine: `${group.title}: ${STATUS_LABELS[status]} for every step (set by the person in the ${viewName})`,
  };
}

export function noteWrite(occurrence: DayOccurrence, note: string, expectedRevision: string, viewName: string): Write {
  return {
    tool: "update_occurrence_note",
    args: { occurrence_id: occurrence.id, note, expected_revision: expectedRevision },
    contextLine: `${occurrence.behavior_title}: note saved (by the person in the ${viewName})`,
    note: { id: occurrence.id, cleared: note.trim() === "" },
  };
}

/** What the person saw when the note editor opened: the saved note and its revision. */
export type NoteBase<Revision = string> = Readonly<{ id: string; note: string | null; revision: Revision }>;

export const noteBaseOf = (occurrence: DayOccurrence): NoteBase => ({ id: occurrence.id, note: occurrence.note, revision: occurrence.revision });

/**
 * The revision a note save sends. A re-read while the editor is open may bring a newer
 * revision. It is adopted only when the saved note still reads as it did when the editor
 * opened, because then the draft overwrites nothing the person has not seen. Otherwise
 * the save carries the old revision, so the server refuses it as a conflict.
 */
export function noteSaveRevision<Revision>(base: NoteBase<Revision>, now: NoteBase<Revision>): Revision {
  return now.note === base.note ? now.revision : base.revision;
}
