"use client";

import { useRefresh } from "@cadence/ui/runtime";
import {
  createContext,
  startTransition,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { noticeText } from "@cadence/core/notices";
import { resolveNoteUpdate } from "@cadence/core/resolvers/status.resolver";
import type { NoteShortcut } from "@cadence/core/types/note-shortcut";

import type {
  OccurrenceActionState,
  OccurrenceFormAction,
} from "@/lib/types/timeline";
import { DesktopDraftGuard } from "@/lib/desktop-draft";

export const NOTE_AUTO_SAVE_DELAY_MS = 750;
export const NOTE_CLOSED_SAVED_MS = 2_500;
export const NOTE_ACTION_FOOTER_CLASS = "flex flex-wrap items-center gap-x-3 gap-y-1";
export const NOTE_SAVED_STATUS_CLASS = "italic text-muted-readable";

/**
 * Shared inline "Saved" indicator for collapsed note summaries (`OccurrenceNoteForm`,
 * `DayNoteControl`) so closed and open states use the exact same Readable Ash italic style.
 */
export function NoteSavedIndicator() {
  return (
    <span
      className={`shrink-0 text-xs font-normal ${NOTE_SAVED_STATUS_CLASS}`}
      data-notice="timeline.note-saved"
      data-note-saved="true"
    >
      {noticeText("timeline.note-saved")}
    </span>
  );
}

export type NoteShortcutDismissHandler = (poolId: string, key: string) => Promise<void> | void;

const NoteShortcutDismissContext = createContext<NoteShortcutDismissHandler | null>(null);

export function NoteShortcutDismissProvider({
  onDismiss,
  children,
}: Readonly<{
  onDismiss: NoteShortcutDismissHandler;
  children: ReactNode;
}>) {
  return (
    <NoteShortcutDismissContext.Provider value={onDismiss}>
      {children}
    </NoteShortcutDismissContext.Provider>
  );
}

export type NoteEditorProps = Readonly<{
  /** Hidden fields that identify the note target, such as occurrence_id or local_date. */
  targetFields: Readonly<Record<string, string>>;
  note: string;
  action: OccurrenceFormAction;
  shortcuts?: readonly NoteShortcut[];
  poolId?: string;
  onDismissShortcut?: NoteShortcutDismissHandler;
  compact?: boolean;
  label?: string;
  hideLabel?: boolean;
  placeholder?: string;
  shortcutsLabel?: string;
  autoFocus?: boolean;
  focusSignal?: number;
  /**
   * Each increase asks the editor to finish as Done does: save an unsaved draft, wait for
   * a save in flight, then call `onDone`. For a parent whose own control closes the note.
   */
  doneSignal?: number;
  autoSave?: boolean;
  /** False leaves out Done, for a note that sits inside a larger editor with its own close control. */
  showDone?: boolean;
  onSaved?: (savedNote: string) => void;
  onDone?: (result: Readonly<{ saved: boolean }>) => void;
}>;

const EMPTY_ACTION_STATE: OccurrenceActionState = {
  status: "idle",
  message: "",
};

export function reconcileSavedNoteDraft({
  submittedDraft,
  submittedRevision,
  currentDraft,
  currentRevision,
}: Readonly<{
  submittedDraft: string;
  submittedRevision: number;
  currentDraft: string;
  currentRevision: number;
}>): string {
  return submittedRevision === currentRevision ? submittedDraft : currentDraft;
}

export function insertNoteShortcutDraft(draft: string, shortcut: string): string {
  return draft ? `${draft}\n${shortcut}` : shortcut;
}

/**
 * The shared note editor for Occurrence notes, day notes and the note of an existing
 * Period. It owns the compare-and-set expected note, auto-save, and unsaved-draft
 * handling. The field and its shortcut chips are `NoteField`.
 */
export function NoteEditor({
  targetFields,
  note,
  action,
  shortcuts = [],
  poolId,
  onDismissShortcut,
  compact = false,
  label = "Note",
  hideLabel = false,
  placeholder = "Add a note",
  shortcutsLabel = "Note shortcuts",
  autoFocus = false,
  focusSignal = 0,
  doneSignal = 0,
  autoSave = true,
  showDone = true,
  onSaved,
  onDone,
}: NoteEditorProps) {
  const [state, formAction, isPending] = useActionState(action, EMPTY_ACTION_STATE);
  const refresh = useRefresh();
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const draftRevisionRef = useRef(0);
  const draftValueRef = useRef(note);
  const [draftValue, setDraftValue] = useState(note);
  const expectedNoteRef = useRef(note);
  const [expectedNoteValue, setExpectedNoteValue] = useState(note);
  const lastSyncedNotePropRef = useRef(note);
  const latestExternalNoteRef = useRef<string | null>(null);
  const [latestExternalNote, setLatestExternalNote] = useState<string | null>(null);
  const lastProcessedStateRef = useRef(state);
  const sawPendingRef = useRef(false);
  const inFlightRef = useRef(false);
  const submittedDraftRef = useRef<{
    value: string;
    revision: number;
  } | null>(null);
  const usedShortcutRef = useRef(false);
  const [usedShortcutValue, setUsedShortcutValue] = useState(false);

  const isPendingRef = useRef(isPending);
  const isErrorRef = useRef(state.status === "error");
  const targetFieldsRef = useRef(targetFields);
  const onSavedRef = useRef(onSaved);
  const onDoneRef = useRef(onDone);

  useEffect(() => {
    isPendingRef.current = isPending;
    isErrorRef.current = state.status === "error";
    targetFieldsRef.current = targetFields;
    onSavedRef.current = onSaved;
    onDoneRef.current = onDone;
  });

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedSaveRef = useRef(false);
  const closeAfterSaveRef = useRef(false);
  const savedSinceOpenRef = useRef(false);

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const submitCurrentDraft = useCallback((options?: Readonly<{ rebaseToLatest?: boolean }>) => {
    cancelDebounce();
    if (inFlightRef.current || isPendingRef.current) {
      queuedSaveRef.current = true;
      return;
    }
    if (options?.rebaseToLatest && latestExternalNoteRef.current !== null) {
      const latestCanonical = latestExternalNoteRef.current;
      expectedNoteRef.current = latestCanonical;
      setExpectedNoteValue(latestCanonical);
    }
    const formData = new FormData();
    for (const [name, value] of Object.entries(targetFieldsRef.current)) {
      formData.set(name, value);
    }
    formData.set("note", draftValueRef.current);
    formData.set("expected_note", expectedNoteRef.current);
    formData.set("used_shortcut", String(usedShortcutRef.current));
    queuedSaveRef.current = false;
    sawPendingRef.current = false;
    inFlightRef.current = true;
    submittedDraftRef.current = {
      value: draftValueRef.current,
      revision: draftRevisionRef.current,
    };
    startTransition(() => {
      formAction(formData);
    });
  }, [cancelDebounce, formAction]);

  useEffect(() => cancelDebounce, [cancelDebounce]);

  useEffect(() => {
    if (focusSignal <= 0) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    const length = textarea.value.length;
    textarea.setSelectionRange(length, length);
  }, [focusSignal]);

  useEffect(() => {
    if (isPending) {
      sawPendingRef.current = true;
      return;
    }
    if (state === lastProcessedStateRef.current && !sawPendingRef.current) return;
    lastProcessedStateRef.current = state;
    sawPendingRef.current = false;
    inFlightRef.current = false;

    const submittedDraft = submittedDraftRef.current;
    if (state.status !== "idle" && submittedDraft) {
      submittedDraftRef.current = null;
      if (state.status === "success") {
        isErrorRef.current = false;
        const canonicalSaved = canonicalNoteValue(submittedDraft.value);
        expectedNoteRef.current = canonicalSaved;
        setExpectedNoteValue(canonicalSaved);
        latestExternalNoteRef.current = null;
        setLatestExternalNote(null);
        savedSinceOpenRef.current = true;
      }
      if (textareaRef.current) {
        textareaRef.current.value = reconcileSavedNoteDraft({
          submittedDraft: submittedDraft.value,
          submittedRevision: submittedDraft.revision,
          currentDraft: draftValueRef.current,
          currentRevision: draftRevisionRef.current,
        });
        draftValueRef.current = textareaRef.current.value;
        setDraftValue(textareaRef.current.value);
      }
      if (state.status === "success" && submittedDraft.revision === draftRevisionRef.current) {
        usedShortcutRef.current = false;
        setUsedShortcutValue(false);
      }

      if (state.status === "success") {
        onSavedRef.current?.(expectedNoteRef.current);
        refresh();
        const stillDirty = canonicalNoteValue(draftValueRef.current) !== expectedNoteRef.current;
        if (stillDirty && (queuedSaveRef.current || closeAfterSaveRef.current)) {
          submitCurrentDraft();
        } else if (!stillDirty && closeAfterSaveRef.current) {
          closeAfterSaveRef.current = false;
          savedSinceOpenRef.current = false;
          onDoneRef.current?.({ saved: true });
        }
      } else if (state.status === "error") {
        isErrorRef.current = true;
        closeAfterSaveRef.current = false;
        queuedSaveRef.current = false;
        refresh();
      }
    }
  }, [isPending, refresh, state, submitCurrentDraft]);

  useEffect(() => {
    if (note === lastSyncedNotePropRef.current) return;
    lastSyncedNotePropRef.current = note;
    const canonicalIncoming = canonicalNoteValue(note);
    if (canonicalIncoming === expectedNoteRef.current) {
      latestExternalNoteRef.current = null;
      setLatestExternalNote(null);
      return;
    }
    if (canonicalNoteValue(draftValueRef.current) !== expectedNoteRef.current) {
      latestExternalNoteRef.current = canonicalIncoming;
      setLatestExternalNote(canonicalIncoming);
      return;
    }

    expectedNoteRef.current = note;
    setExpectedNoteValue(note);
    latestExternalNoteRef.current = null;
    setLatestExternalNote(null);
    draftValueRef.current = note;
    setDraftValue(note);
    usedShortcutRef.current = false;
    setUsedShortcutValue(false);
    if (textareaRef.current) textareaRef.current.value = note;
  }, [note]);

  const isDirty = canonicalNoteValue(draftValue) !== expectedNoteValue;

  const handleDone = useCallback(() => {
    cancelDebounce();
    const currentlyDirty = canonicalNoteValue(draftValueRef.current) !== expectedNoteRef.current;
    if (inFlightRef.current || isPendingRef.current) {
      closeAfterSaveRef.current = true;
      if (currentlyDirty) {
        queuedSaveRef.current = true;
      }
      return;
    }
    if (currentlyDirty) {
      closeAfterSaveRef.current = true;
      submitCurrentDraft();
      return;
    }
    const hadSaved = savedSinceOpenRef.current || state.status === "success";
    savedSinceOpenRef.current = false;
    onDoneRef.current?.({ saved: hadSaved });
  }, [cancelDebounce, state.status, submitCurrentDraft]);

  const handleDoneRef = useRef(handleDone);
  useEffect(() => {
    handleDoneRef.current = handleDone;
  });
  useEffect(() => {
    if (doneSignal > 0) handleDoneRef.current();
  }, [doneSignal]);

  const activeBaseline = useCallback(() => (
    (inFlightRef.current || isPendingRef.current) && submittedDraftRef.current
      ? canonicalNoteValue(submittedDraftRef.current.value)
      : expectedNoteRef.current
  ), []);

  const isAwaitingConflictReview = () =>
    isErrorRef.current && latestExternalNoteRef.current !== null;

  const handleBlur = (event: FocusEvent<HTMLTextAreaElement>) => {
    if (!autoSave) return;
    if (isAwaitingConflictReview()) return;
    if (event.relatedTarget instanceof Node && formRef.current?.contains(event.relatedTarget)) {
      return;
    }
    cancelDebounce();
    if (canonicalNoteValue(draftValueRef.current) !== activeBaseline()) {
      submitCurrentDraft();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      handleDone();
    } else if (event.key === "Escape") {
      event.preventDefault();
      handleDone();
    }
  };

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={() => {
        cancelDebounce();
        queuedSaveRef.current = false;
        sawPendingRef.current = false;
        inFlightRef.current = true;
        submittedDraftRef.current = {
          value: draftValueRef.current,
          revision: draftRevisionRef.current,
        };
      }}
      className={["grid", compact ? "gap-1" : "gap-3"].join(" ")}
    >
      <DesktopDraftGuard
        dirty={isDirty}
        pending={isPending}
        onDiscard={() => {
          cancelDebounce();
          queuedSaveRef.current = false;
          closeAfterSaveRef.current = false;
          const saved = expectedNoteRef.current;
          draftRevisionRef.current += 1;
          draftValueRef.current = saved;
          setDraftValue(saved);
          usedShortcutRef.current = false;
          setUsedShortcutValue(false);
          if (textareaRef.current) textareaRef.current.value = saved;
        }}
      />
      {Object.entries(targetFields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <input type="hidden" name="expected_note" value={expectedNoteValue} readOnly />
      <input type="hidden" name="used_shortcut" value={String(usedShortcutValue)} readOnly />
      <NoteField
        textareaRef={textareaRef}
        defaultValue={note}
        shortcuts={shortcuts}
        poolId={poolId}
        onDismissShortcut={onDismissShortcut}
        compact={compact}
        label={label}
        hideLabel={hideLabel}
        placeholder={placeholder}
        shortcutsLabel={shortcutsLabel}
        autoFocus={autoFocus}
        onValueChange={(nextValue) => {
          draftValueRef.current = nextValue;
          setDraftValue(nextValue);
          draftRevisionRef.current += 1;
          cancelDebounce();
          if (
            autoSave &&
            !isAwaitingConflictReview() &&
            canonicalNoteValue(nextValue) !== activeBaseline()
          ) {
            debounceTimerRef.current = setTimeout(() => {
              debounceTimerRef.current = null;
              if (
                !isAwaitingConflictReview() &&
                canonicalNoteValue(draftValueRef.current) !== activeBaseline()
              ) {
                submitCurrentDraft();
              }
            }, NOTE_AUTO_SAVE_DELAY_MS);
          }
        }}
        onShortcutInsert={(nextValue) => {
          draftValueRef.current = nextValue;
          setDraftValue(nextValue);
          draftRevisionRef.current += 1;
          usedShortcutRef.current = true;
          setUsedShortcutValue(true);
          if (autoSave && !isAwaitingConflictReview()) {
            submitCurrentDraft();
          }
        }}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />

      <div className={NOTE_ACTION_FOOTER_CLASS}>
        {state.status === "error" ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => submitCurrentDraft({ rebaseToLatest: true })}
            className="timeline-status-action product-action product-action-primary min-h-11 py-1 text-sm font-bold sm:min-h-8"
          >
            Try again
          </button>
        ) : showDone ? (
          <button
            type="button"
            disabled={isPending}
            onClick={handleDone}
            className="timeline-status-action product-action product-action-primary min-h-11 py-1 text-sm font-bold sm:min-h-8"
          >
            Done
          </button>
        ) : null}
        {state.status === "error" && onDone ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              closeAfterSaveRef.current = false;
              savedSinceOpenRef.current = false;
              onDoneRef.current?.({ saved: false });
            }}
            className="timeline-status-action product-action product-action-secondary min-h-11 py-1 text-sm font-bold sm:min-h-8"
          >
            Close
          </button>
        ) : null}
        <NoteStatusMessage state={state} isPending={isPending} isDirty={isDirty} />
      </div>
      {state.status === "error" && latestExternalNote !== null ? (
        <div
          className="border border-line bg-surface px-3 py-2 text-sm leading-6 text-foreground"
          data-latest-note-review="true"
        >
          <p className="font-bold text-muted-readable">Latest saved note</p>
          <p className="whitespace-pre-wrap break-words">
            {latestExternalNote || "Cleared elsewhere."}
          </p>
        </div>
      ) : null}
    </form>
  );
}

export type NoteFieldProps = Readonly<{
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Uncontrolled: the starting text. Pass this or `value`. */
  defaultValue?: string;
  /** Controlled: the text to show, for a field that belongs to a larger form's draft. */
  value?: string;
  /** The ID of the form this field submits with, when it is not inside that form. */
  form?: string;
  shortcuts?: readonly NoteShortcut[];
  poolId?: string;
  onDismissShortcut?: NoteShortcutDismissHandler;
  compact?: boolean;
  label?: string;
  hideLabel?: boolean;
  placeholder?: string;
  shortcutsLabel?: string;
  autoFocus?: boolean;
  /** The person typed. */
  onValueChange: (value: string) => void;
  /** A shortcut chip added its text; `value` is the whole note after it. */
  onShortcutInsert: (value: string) => void;
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}>;

/**
 * The note field every note uses: shortcut chips above one text area. It owns the
 * look and the chips; the caller owns saving. `NoteEditor` wraps it with auto-save.
 * A form that saves the note with its other fields, such as a new Period, uses it
 * directly with `value`.
 */
export function NoteField({
  textareaRef,
  defaultValue,
  value,
  form,
  shortcuts = [],
  poolId,
  onDismissShortcut,
  compact = false,
  label = "Note",
  hideLabel = false,
  placeholder = "Add a note",
  shortcutsLabel = "Note shortcuts",
  autoFocus = false,
  onValueChange,
  onShortcutInsert,
  onBlur,
  onKeyDown,
}: NoteFieldProps) {
  const refresh = useRefresh();
  const contextDismiss = useContext(NoteShortcutDismissContext);
  const dismissHandler = onDismissShortcut ?? contextDismiss;
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const visibleShortcuts = shortcuts
    .filter((shortcut) => (shortcut.status === "accepted" || shortcut.status === "proposed") && Boolean(shortcut.text) && !dismissedKeys.has(shortcut.key))
    .slice(0, 5);
  const canDismiss = Boolean(dismissHandler && poolId);

  return (
    <>
      {visibleShortcuts.length > 0 ? (
        <div className="flex flex-wrap gap-2" aria-label={shortcutsLabel}>
          {visibleShortcuts.map((shortcut) => {
            const text = shortcut.text!;
            return (
              <span key={shortcut.key} className="inline-flex max-w-full items-stretch">
                <button
                  type="button"
                  className="product-action product-action-secondary min-h-11 max-w-full break-words py-2 text-left text-sm"
                  onClick={() => {
                    const textarea = textareaRef.current;
                    if (!textarea) return;
                    const nextValue = insertNoteShortcutDraft(textarea.value, text);
                    if (value === undefined) textarea.value = nextValue;
                    textarea.focus();
                    onShortcutInsert(nextValue);
                  }}
                >
                  {text}
                </button>
                {canDismiss ? (
                  <button
                    type="button"
                    aria-label={`Dismiss shortcut "${text}"`}
                    title="Dismiss shortcut"
                    className="product-action product-action-secondary min-h-11 border-l-0 px-2 py-2 text-sm text-muted-readable hover:text-foreground"
                    onClick={() => {
                      setDismissedKeys((prev) => new Set([...prev, shortcut.key]));
                      void Promise.resolve(dismissHandler!(poolId!, shortcut.key)).then(() => {
                        refresh();
                      });
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
      <label
        className={[
          "grid font-bold text-foreground",
          compact ? "gap-1" : "gap-2",
        ].join(" ")}
      >
        <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
        <textarea
          ref={textareaRef}
          name="note"
          form={form}
          {...(value === undefined ? { defaultValue } : { value })}
          onChange={(event) => onValueChange(event.currentTarget.value)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          rows={3}
          autoFocus={autoFocus}
          data-surface="default"
          className="min-h-24 resize-y border border-line bg-background px-3 py-2 text-base font-normal leading-7 text-foreground placeholder:text-muted-readable"
          placeholder={placeholder}
        />
      </label>
    </>
  );
}

function canonicalNoteValue(note: string): string {
  return resolveNoteUpdate({ note }).note ?? "";
}

function NoteStatusMessage({
  state,
  isPending,
  isDirty,
}: Readonly<{
  state: OccurrenceActionState;
  isPending: boolean;
  isDirty: boolean;
}>) {
  const isError = !isPending && state.status === "error" && Boolean(state.message);
  const noticeId = isPending
    ? "timeline.note-saving"
    : isError
      ? undefined
      : state.status === "success" && !isDirty
        ? "timeline.note-saved"
        : undefined;
  const message = isError
    ? state.message
    : noticeId
      ? noticeText(noticeId)
      : "";

  if (!message) {
    return null;
  }

  return (
    <p
      className={[
        "text-sm leading-6",
        isError ? "basis-full text-alert-signal" : NOTE_SAVED_STATUS_CLASS,
      ].join(" ")}
      data-notice={noticeId}
      role={isError ? "alert" : "status"}
    >
      {message}
    </p>
  );
}
