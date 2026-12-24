// The words every view shares: the day view's notices, the controls and the status words.
import catalog from "../../core/src/notices/catalog/day-view.json";
import { words } from "./words";

export const { text: notice, alert: noticeAlert } = words(catalog);

/** Control and section labels. The status words are Cadence's domain terms. */
export const LABELS = {
  today: "Today",
  completed: "Completed",
  notCompleted: "Not Completed",
  note: "Note",
  editNote: "Edit note",
  saveNote: "Save note",
  cancel: "Cancel",
  dayNote: "Day note",
  showSteps: "Show steps",
  hideSteps: "Hide steps",
} as const;

export const STATUS_LABELS = {
  unresolved: "Unresolved",
  completed: "Completed",
  not_completed: "Not Completed",
} as const;
