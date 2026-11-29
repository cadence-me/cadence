"use client";

import { Temporal } from "@js-temporal/polyfill";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRefresh } from "@cadence/ui/runtime";
import type {
  BriefMoveAnswerKind,
  BriefMoveAnswerRequest,
  BriefMoveAnswerResponse,
  BriefMoveConflictLine,
  BriefMoveLine,
  BriefMoveRefusal,
  BriefMoves,
  BriefPlanningContext,
} from "@cadence/core/types/brief-moves";
import { noticeText } from "@cadence/core/notices";
import { alongsidePairingGuessNote } from "@cadence/core/resolvers/alongside.resolver";
import { AlertNotice } from "@/components/feedback/AlertNotice";
import { Notice } from "@/components/feedback/Notice";
import { moveTimeLabel, useOccurrenceMoves, wallTime } from "@/components/timeline/OccurrenceMoves";
import type { BriefMoveClient } from "@/lib/ui/daily-brief-moves";
import { DailyBriefRequestError } from "@/lib/ui/daily-brief";
import { getLocalStorage } from "@/lib/ui/browser-storage";

/**
 * Advisor plan Phase 3 (3B): the brief's move lines. Each line reads like text: the
 * Behavior, "9:00 AM → 11:30 AM", a plain reason, then Yes · No · Other time as
 * underlined text links (DESIGN.md, "Daily Brief"). Answers apply at once; Yes opens
 * the shared move drawer with Undo. The server checks every answer at tap time; a
 * refusal shows in the alert style under its line. Nothing is typed except a time or
 * a length the person picks.
 */

export type BriefMoveLinesProps = Readonly<{
  moves: BriefMoves;
  client: BriefMoveClient;
  /** What the screen holds at tap time: calendar busy times and the travel-times token. */
  planningContext: () => BriefPlanningContext;
}>;

/** One short line the first time a person uses each answer (stored per browser). */
export const BRIEF_ANSWER_EXPLAINERS: Readonly<Partial<Record<BriefMoveAnswerKind, string>>> = Object.freeze({
  // Yes, No, Other time, Already did it, Undo and Stop suggesting moves need none:
  // the line's own note already says what happened.
  accept_all: noticeText("brief-moves.accept-all-explainer"),
});

const EXPLAINED_KEY = "cadence.daily-brief.answers-explained.v1";

type LineUi = Readonly<{
  pending?: boolean;
  refusal?: BriefMoveRefusal | null;
  explainer?: string | null;
  panel?: "other_time" | "length" | null;
  /** After a move or Undo: the item's newest revision, sent with the next answer. */
  revision?: string;
  /** After a move: where the item is now. */
  movedTo?: string | null;
  /** The person turned suggestions off for this Behavior from this line. */
  neverMoved?: boolean;
}>;

export const LINK = "-my-2 inline-block py-2 underline underline-offset-2 hover:text-foreground disabled:cursor-default disabled:opacity-60";
const OPEN_STATUSES = new Set(["proposed"]);

/**
 * Answers given in this page session, per brief. Close unmounts the lines, and Today's
 * brief or a Timeline remount shows the same brief object again; without this the lines
 * would come back unanswered and a second Yes would be refused as closed.
 */
type AnsweredLines = Readonly<{ moves: BriefMoves; ui: Readonly<Record<string, LineUi>>; keptConflicts: ReadonlySet<string> }>;
const answeredByBrief = new WeakMap<BriefMoves, AnsweredLines>();

/** Keeps what an answer left on the line; drops transient state such as an open panel. */
function settledUi(ui: Readonly<Record<string, LineUi>>): Readonly<Record<string, LineUi>> {
  return Object.fromEntries(Object.entries(ui).map(([id, line]) => [id, { ...line, pending: false, panel: null, explainer: null }]));
}

export function BriefMoveLines({ moves: initial, client, planningContext }: BriefMoveLinesProps) {
  const refresh = useRefresh();
  const timeline = useOccurrenceMoves();
  const [restored] = useState(() => answeredByBrief.get(initial));
  const [moves, setMoves] = useState(restored?.moves ?? initial);
  const [ui, setUi] = useState<Readonly<Record<string, LineUi>>>(restored?.ui ?? {});
  const [batchPending, setBatchPending] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [batchExplainer, setBatchExplainer] = useState<string | null>(null);
  const [keptConflicts, setKeptConflicts] = useState<ReadonlySet<string>>(restored?.keptConflicts ?? new Set());
  // Answers read the newest lines and revisions, including from the drawer's Undo later on.
  // A Refresh brings a new brief object, so answers never carry over to another brief.
  const movesRef = useRef(moves);
  const uiRef = useRef(ui);
  useEffect(() => {
    movesRef.current = moves;
    uiRef.current = ui;
  }, [moves, ui]);
  useEffect(() => {
    answeredByBrief.set(initial, { moves, ui: settledUi(ui), keptConflicts });
  }, [initial, moves, ui, keptConflicts]);

  const patchUi = useCallback((proposalId: string, patch: LineUi) => {
    setUi((current) => ({ ...current, [proposalId]: { ...current[proposalId], ...patch } }));
  }, []);

  const replaceLine = useCallback((proposalId: string, line: BriefMoveLine | null) => {
    setMoves((current) => ({
      ...current,
      lines: line
        ? current.lines.map((existing) => existing.proposalId === proposalId ? line : existing)
        : current.lines.filter((existing) => existing.proposalId !== proposalId),
    }));
  }, []);

  // Re-check on open: lines whose time was taken after the brief was written arrive
  // already re-planned. Failures change nothing; Yes still checks again on the server.
  useEffect(() => {
    const shownLines = movesRef.current.lines;
    if (!client.recheck || !shownLines.some((line) => OPEN_STATUSES.has(line.status))) return;
    const controller = new AbortController();
    const proposalIds = shownLines.filter((line) => OPEN_STATUSES.has(line.status)).map((line) => line.proposalId);
    client.recheck({ localDate: initial.localDate, context: planningContext(), proposalIds }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        for (const entry of response.replaced) replaceLine(entry.proposalId, entry.line);
      })
      .catch(() => undefined);
    return () => controller.abort();
    // Once per mount: the bubble remounts this component on every open and reopen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Sends one answer for one line and folds the result back in. */
  const answer = useCallback(async (line: BriefMoveLine, request: BriefMoveAnswerRequest): Promise<BriefMoveAnswerResponse | null> => {
    patchUi(line.proposalId, { pending: true, refusal: null });
    try {
      const response = await client.answer(request);
      const result = response.results.find((entry) => entry.proposalId === line.proposalId) ?? response.results[0];
      if (!result) return response;
      if (result.outcome === "refused") {
        patchUi(line.proposalId, { refusal: result.refusal });
        if (result.line) replaceLine(line.proposalId, result.line);
        refresh();
        return response;
      }
      if (result.line) replaceLine(line.proposalId, result.line);
      patchUi(line.proposalId, {
        panel: null,
        explainer: firstUseExplainer(request.kind),
        ...(request.kind === "never_move" ? { neverMoved: true } : {}),
        ...(result.occurrence ? { revision: result.occurrence.revision, movedTo: result.occurrence.effectiveStartAt } : {}),
      });
      if (result.occurrence) refresh();
      return response;
    } catch (error) {
      patchUi(line.proposalId, { refusal: requestRefusal(error) });
      return null;
    } finally {
      patchUi(line.proposalId, { pending: false });
    }
  }, [client, patchUi, refresh, replaceLine]);

  const undo = useCallback(async (line: BriefMoveLine) => {
    const current = movesRef.current.lines.find((entry) => entry.proposalId === line.proposalId) ?? line;
    const response = await answer(current, { kind: "undo", proposalId: current.proposalId, expectedRevision: revisionAfter(current, uiRef.current), idempotencyKey: newKey() });
    if (response?.results.some((result) => result.outcome === "applied")) timeline?.dismissMoveConfirmation(current.occurrenceId);
  }, [answer, timeline]);

  /** Opens the shared drawer for a move the brief applied, with the brief's Undo. */
  const confirm = useCallback((line: BriefMoveLine, response: BriefMoveAnswerResponse) => {
    const result = response.results.find((entry) => entry.proposalId === line.proposalId);
    if (!timeline || result?.outcome !== "applied" || !result.moveId) return;
    const applied = result.line ?? line;
    const start = result.occurrence?.effectiveStartAt ?? applied.to.startAt;
    timeline.confirmBriefMove({
      occurrenceId: line.occurrenceId,
      title: line.title,
      moveId: result.moveId,
      from: moveTimeLabel(line.from.startAt, line.timezone),
      to: moveTimeLabel(start, line.timezone),
      showFirstMoveLine: response.showFirstMoveLine,
      onUndo: () => undo(applied),
    });
  }, [timeline, undo]);

  const yes = async (line: BriefMoveLine) => {
    const response = await answer(line, { kind: "yes", proposalId: line.proposalId, expectedRevision: line.expectedRevision, context: planningContext(), idempotencyKey: newKey() });
    if (response) confirm(line, response);
  };
  const otherTime = async (line: BriefMoveLine, startAt: string) => {
    const response = await answer(line, { kind: "other_time", proposalId: line.proposalId, expectedRevision: revisionAfter(line, uiRef.current), startAt, context: planningContext(), idempotencyKey: newKey() });
    if (response) confirm(line, response);
  };

  const replan = async (line: BriefMoveLine) => {
    patchUi(line.proposalId, { pending: true, refusal: null });
    try {
      const response = await client.replan({ proposalId: line.proposalId, context: planningContext() });
      if (response.line) {
        replaceLine(line.proposalId, response.line);
        setUi((current) => {
          const next = { ...current };
          delete next[line.proposalId];
          return next;
        });
      } else {
        patchUi(line.proposalId, { refusal: { reason: "no_time", message: noticeText("brief-moves.no-time-fits"), alternatives: [], revision: null } });
      }
    } catch (error) {
      patchUi(line.proposalId, { refusal: requestRefusal(error) });
    } finally {
      patchUi(line.proposalId, { pending: false });
    }
  };

  const changeLength = async (line: BriefMoveLine, minutes: number) => {
    patchUi(line.proposalId, { pending: true, refusal: null });
    try {
      await client.length({ behaviorId: line.behaviorId, minutes, expectedBehaviorRevision: line.behaviorRevision });
      patchUi(line.proposalId, { panel: null });
      // The line's end time used the old length; Re-plan builds it again with the new one.
      await replan(line);
    } catch (error) {
      patchUi(line.proposalId, { refusal: requestRefusal(error), pending: false });
    }
  };

  const open = moves.lines.filter((line) => OPEN_STATUSES.has(line.status));
  // A line answered No (or undone) leaves the brief, unless it still offers "Don't suggest
  // moving this" or has something to say: the person needs its reason to make that choice.
  const shown = moves.lines.filter((line) => line.status !== "superseded" && line.status !== "withdrawn"
    && !((line.status === "declined" || line.status === "undone") && !line.offerNeverMove && !ui[line.proposalId]?.neverMoved && !ui[line.proposalId]?.refusal));
  const conflicts = moves.conflicts.filter((conflict) => !keptConflicts.has(conflict.conflictId));

  const acceptAll = async () => {
    if (batchPending || open.length < 2) return;
    setBatchPending(true);
    setBatchNotice(null);
    try {
      const response = await client.answer({
        kind: "accept_all",
        lines: open.map((line) => ({ proposalId: line.proposalId, expectedRevision: line.expectedRevision })),
        context: planningContext(),
        idempotencyKey: newKey(),
      });
      for (const result of response.results) {
        if (result.line) replaceLine(result.proposalId, result.line);
        if (result.outcome === "refused") patchUi(result.proposalId, { refusal: result.refusal });
      }
      setMoves((current) => ({ ...current, undoAllBatchId: response.batchId }));
      const refused = response.results.filter((result) => result.outcome === "refused").length;
      if (refused) setBatchNotice(noticeText("brief-moves.batch-refused", { count: refused }));
      setBatchExplainer(firstUseExplainer("accept_all"));
      if (response.results.some((result) => result.outcome === "applied")) refresh();
    } catch (error) {
      setBatchNotice(requestRefusal(error).message);
    } finally {
      setBatchPending(false);
    }
  };

  const undoAll = async () => {
    const batchId = moves.undoAllBatchId;
    if (!batchId || batchPending) return;
    setBatchPending(true);
    setBatchNotice(null);
    try {
      const response = await client.answer({ kind: "undo_all", batchId, idempotencyKey: newKey() });
      for (const result of response.results) {
        if (result.line) replaceLine(result.proposalId, result.line);
        if (result.outcome === "applied" && result.line) timeline?.dismissMoveConfirmation(result.line.occurrenceId);
      }
      setMoves((current) => ({ ...current, undoAllBatchId: null }));
      // The explainer names Accept all and Undo all; once both links are gone it describes nothing.
      setBatchExplainer(null);
      if (response.results.some((result) => result.outcome === "applied")) refresh();
    } catch (error) {
      setBatchNotice(requestRefusal(error).message);
    } finally {
      setBatchPending(false);
    }
  };

  if (!shown.length && !conflicts.length && moves.calendar !== "stale") return null;

  return (
    <div className="mt-3 border-t border-line pt-2" data-brief-moves>
      {moves.calendar === "stale" ? <Notice id="brief-moves.calendar-stale" className="mb-2" /> : null}
      {(moves.acceptAll && open.length >= 2) || moves.undoAllBatchId ? <p className="text-sm leading-6" data-brief-accept-all>
        {moves.acceptAll && open.length >= 2
          ? <button type="button" className={`font-bold text-foreground ${LINK}`} disabled={batchPending} onClick={() => void acceptAll()}>Accept all</button>
          : null}
        {moves.acceptAll && open.length >= 2 && moves.undoAllBatchId ? " · " : null}
        {moves.undoAllBatchId
          ? <button type="button" className={LINK} disabled={batchPending} onClick={() => void undoAll()} data-brief-undo-all>Undo all</button>
          : null}
      </p> : null}
      {batchNotice ? <AlertNotice kind="write_refused" variant="inline" size="compact" className="mb-2">{batchNotice}</AlertNotice> : null}
      {batchExplainer ? <p className="text-xs leading-5 text-muted-readable" data-brief-explainer>{batchExplainer}</p> : null}
      <ul className="grid gap-3">
        {shown.map((line) => <MoveLine
          key={line.proposalId}
          line={line}
          ui={ui[line.proposalId] ?? {}}
          onYes={() => void yes(line)}
          onNo={() => void answer(line, { kind: "no", proposalId: line.proposalId, idempotencyKey: newKey() })}
          onAlreadyDone={() => void answer(line, { kind: "already_done", proposalId: line.proposalId, expectedRevision: line.expectedRevision, idempotencyKey: newKey() })}
          onNeverMove={() => void answer(line, { kind: "never_move", proposalId: line.proposalId, idempotencyKey: newKey() })}
          onUndo={() => void undo(line)}
          onOtherTime={(startAt) => void otherTime(line, startAt)}
          onReplan={() => void replan(line)}
          onLength={(minutes) => void changeLength(line, minutes)}
          onPanel={(panel) => patchUi(line.proposalId, { panel, refusal: null })}
        />)}
        {conflicts.map((conflict) => <ConflictLine
          key={conflict.conflictId}
          conflict={conflict}
          timezone={moves.timezone}
          onKeep={timeline ? async () => { if (await timeline.keep(conflict.conflictId)) setKeptConflicts((current) => new Set(current).add(conflict.conflictId)); } : null}
          onMove={timeline ? () => timeline.openMenu(conflict.occurrenceId) : null}
        />)}
      </ul>
    </div>
  );
}

type MoveLineProps = Readonly<{
  line: BriefMoveLine;
  ui: LineUi;
  onYes: () => void;
  onNo: () => void;
  onAlreadyDone: () => void;
  onNeverMove: () => void;
  onUndo: () => void;
  onOtherTime: (startAt: string) => void;
  onReplan: () => void;
  onLength: (minutes: number) => void;
  onPanel: (panel: LineUi["panel"]) => void;
}>;

function MoveLine({ line, ui, onYes, onNo, onAlreadyDone, onNeverMove, onUndo, onOtherTime, onReplan, onLength, onPanel }: MoveLineProps) {
  const from = moveTimeLabel(line.from.startAt, line.timezone);
  const to = moveTimeLabel(line.to.startAt, line.timezone);
  const closed = line.status === "declined" || line.status === "undone" || line.status === "already_done";
  const moved = (line.status === "accepted" || line.status === "other_time") && !!line.moveId;
  const pending = !!ui.pending;
  const pairingGuess = alongsidePairingGuessNote(line.pairing?.guesses);
  return (
    <li className="break-words text-sm leading-6 [overflow-wrap:anywhere]"
      data-brief-move-line={line.proposalId} data-brief-move-status={line.status}>
      {/* The suggestion as written, unchanged after an answer so its reason still reads true.
          What the answer did goes on the outcome line below. */}
      <p data-brief-move-head>
        <span className="font-bold">{line.title}</span>{" "}
        <span className="whitespace-nowrap tabular-nums">{from} → {to}</span>
        {line.reason ? <>: {line.reason}</> : null}
      </p>
      {/* A routine line shows the steps' summed length, which is no one Behavior's length to correct. */}
      {!closed && !moved && line.length.assumed && !line.routine ? <p className="text-xs leading-5 text-muted-readable">
        {noticeText("brief-moves.length-guess", { minutes: line.length.minutes })} ·{" "}
        <button type="button" className={LINK} disabled={pending} onClick={() => onPanel(ui.panel === "length" ? null : "length")} aria-expanded={ui.panel === "length"}>set length</button>
      </p> : null}
      {/* Audit fix 11 (D33): a pairing that rests on Cadence's guesses says so, quietly. */}
      {!closed && !moved && pairingGuess ? <p className="text-xs leading-5 text-muted-readable" data-brief-pairing-guess>
        {noticeText("alongside.pairing-guess", { kind: pairingGuess })}
      </p> : null}
      {line.status === "proposed" ? <p data-brief-move-actions>
        <ActionLink label="Yes" strong disabled={pending} onClick={onYes} />
        <Dot /><ActionLink label="No" disabled={pending} onClick={onNo} />
        <Dot /><ActionLink label="Other time" disabled={pending} onClick={() => onPanel(ui.panel === "other_time" ? null : "other_time")} expanded={ui.panel === "other_time"} />
        {line.late ? <><Dot /><ActionLink label="Already did it" disabled={pending} onClick={onAlreadyDone} /></> : null}
        {line.offerNeverMove ? <><Dot /><ActionLink label={`Stop suggesting moves for ${line.title}`} disabled={pending} onClick={onNeverMove} /></> : null}
      </p> : <BriefOutcome data-brief-move-actions>
        {moved ? <>{noticeText("brief-moves.moved", { time: movedToLabel(line, ui.movedTo, to) })} <span className="not-italic"><ActionLink label="Undo" disabled={pending} onClick={onUndo} /></span></> : null}
        {line.status === "already_done" ? noticeText("brief-moves.already-done") : null}
        {line.status === "declined" || line.status === "undone" ? noticeText("brief-moves.staying", { time: from }) : null}
        {ui.neverMoved ? <> {noticeText("brief-moves.never-move", { title: line.title })}</> : null}
        {!ui.neverMoved && line.offerNeverMove && (line.status === "declined" || line.status === "undone")
          ? <> <span className="not-italic"><ActionLink label={`Stop suggesting moves for ${line.title}`} disabled={pending} onClick={onNeverMove} /></span></> : null}
      </BriefOutcome>}
      {ui.panel === "other_time" && line.status === "proposed" ? <OtherTimePanel line={line} pending={pending} onPick={onOtherTime} onReplan={onReplan} /> : null}
      {ui.panel === "length" ? <LengthPanel minutes={line.length.minutes} pending={pending} onSave={onLength} onCancel={() => onPanel(null)} /> : null}
      {ui.refusal ? <AlertNotice kind="write_refused" variant="inline" size="compact" className="mt-1"
        action={ui.refusal.alternatives.length ? <span>Free:{" "}{ui.refusal.alternatives.map((instant, index) => <Fragment key={instant}>
          {index ? " · " : ""}<span className="whitespace-nowrap"><button type="button" className={LINK} disabled={pending} onClick={() => onOtherTime(instant)}>{moveTimeLabel(instant, line.timezone)}</button></span>
        </Fragment>)}</span> : undefined}>
        {ui.refusal.message}
      </AlertNotice> : null}
      {ui.explainer ? <p className="text-xs leading-5 text-muted-readable" data-brief-explainer>{ui.explainer}</p> : null}
    </li>
  );
}

/** Other time: the planner's other free starts, a time picker, then Re-plan. */
function OtherTimePanel({ line, pending, onPick, onReplan }: Readonly<{
  line: BriefMoveLine;
  pending: boolean;
  onPick: (startAt: string) => void;
  onReplan: () => void;
}>) {
  const [time, setTime] = useState(() => wallTime(line.to.startAt, line.timezone));
  const picked = pickedInstant(line, time);
  return (
    <div className="mt-1 grid gap-1 border-l border-line pl-3 text-sm leading-6" data-brief-other-time>
      {line.otherTimes.length ? <p>
        <span>Free today: </span>
        {line.otherTimes.map((instant, index) => <Fragment key={instant}>
          {index ? " · " : ""}<span className="whitespace-nowrap"><button type="button" className={LINK} disabled={pending} onClick={() => onPick(instant)}>{moveTimeLabel(instant, line.timezone)}</button></span>
        </Fragment>)}
      </p> : <Notice id="brief-moves.no-other-free-time" />}
      <p className="flex flex-wrap items-center gap-x-2">
        <label htmlFor={`brief-time-${line.proposalId}`}>Or pick a time</label>
        <input id={`brief-time-${line.proposalId}`} type="time" step={300} value={time} onChange={(event) => setTime(event.target.value)}
          className="min-h-11 border-0 border-b border-line bg-transparent px-0 py-1 text-sm tabular-nums focus:border-foreground focus:outline-none sm:min-h-9" />
        <button type="button" className={LINK} disabled={pending || !picked} onClick={() => picked && onPick(picked)}>Move</button>
      </p>
      <p><button type="button" className={LINK} disabled={pending} onClick={onReplan}>Re-plan</button></p>
      <Notice id="brief-moves.replan-explainer" className="text-xs leading-5" />
    </div>
  );
}

function LengthPanel({ minutes, pending, onSave, onCancel }: Readonly<{ minutes: number; pending: boolean; onSave: (minutes: number) => void; onCancel: () => void }>) {
  const [value, setValue] = useState(String(minutes));
  const parsed = Number.parseInt(value, 10);
  const valid = Number.isFinite(parsed) && parsed >= 5 && parsed <= 720;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 border-l border-line pl-3 text-sm leading-6" data-brief-length>
      <label htmlFor="brief-length">Usually takes</label>
      <input id="brief-length" type="number" inputMode="numeric" min={5} max={720} step={5} value={value} onChange={(event) => setValue(event.target.value)}
        className="min-h-11 w-16 border-0 border-b border-line bg-transparent px-0 py-1 text-sm tabular-nums focus:border-foreground focus:outline-none sm:min-h-9" />
      <span>min</span>
      <button type="button" className={LINK} disabled={pending || !valid} onClick={() => onSave(parsed)}>Save</button>
      <span aria-hidden="true">·</span>
      <button type="button" className={LINK} disabled={pending} onClick={onCancel}>Cancel</button>
    </p>
  );
}

/** An open schedule-edit collision (Phase 2), as a line in the brief. */
function ConflictLine({ conflict, timezone, onKeep, onMove }: Readonly<{
  conflict: BriefMoveConflictLine;
  timezone: string;
  onKeep: (() => Promise<void>) | null;
  onMove: (() => void) | null;
}>) {
  const [pending, setPending] = useState(false);
  const at = moveTimeLabel(conflict.at.startAt, timezone);
  return (
    <li className="break-words text-sm leading-6 [overflow-wrap:anywhere]" data-brief-conflict={conflict.conflictId}>
      <p><span className="font-bold">{conflict.title}</span> <span className="whitespace-nowrap tabular-nums">at {at}</span>: {noticeText("brief-moves.conflict",
        { hasOther: conflict.conflictingTitle ? "yes" : "no", other: conflict.conflictingTitle ?? "" })}</p>
      {onKeep || onMove ? <p>
        {onKeep ? <ActionLink label="Keep it here" disabled={pending} onClick={() => { setPending(true); void onKeep().finally(() => setPending(false)); }} /> : null}
        {onKeep && onMove ? <Dot /> : null}
        {onMove ? <ActionLink label="Move it" disabled={pending} onClick={onMove} /> : null}
      </p> : null}
    </li>
  );
}

/**
 * Outcome text: what an answer did ("Moved to 11:30 AM for today. Undo"). Ink italic at
 * the line's size, one style for every outcome in the brief (Emi, Nov 19). Errors use the
 * inline Alert notice instead; notes and assumptions use Readable Ash `text-xs`. Links
 * inside it stay upright (Emi, Nov 19): wrap them in `not-italic`, because the global
 * `button {font: inherit}` ignores font utilities on the button itself.
 */
const OUTCOME_TEXT = "italic";
export function BriefOutcome({ children, ...rest }: Readonly<{ children: ReactNode; "data-brief-move-actions"?: boolean }>) {
  return <p className={OUTCOME_TEXT} data-brief-outcome {...rest}>{children}</p>;
}

export function ActionLink({ label, onClick, disabled, strong = false, expanded }: Readonly<{ label: string; onClick: () => void; disabled?: boolean; strong?: boolean; expanded?: boolean }>) {
  return <button type="button" className={`${strong ? "font-bold text-foreground " : ""}${LINK}`} disabled={disabled} onClick={onClick}
    {...(expanded === undefined ? {} : { "aria-expanded": expanded })}>{label}</button>;
}

/**
 * Where a moved line's item is now: this session's answer first, then the applied time the
 * server saved (`appliedTo`), then the suggestion. Without the saved time, a reload showed
 * the suggested time after Other time.
 */
function movedToLabel(line: BriefMoveLine, movedTo: string | null | undefined, suggested: string): string {
  const at = movedTo ?? line.appliedTo?.startAt;
  return at ? moveTimeLabel(at, line.timezone) : suggested;
}

export function Dot() {
  return <span aria-hidden="true"> · </span>;
}

/** The time picker's wall time on the line's day, as a UTC instant; null when it does not exist that day. */
export function pickedInstant(line: Pick<BriefMoveLine, "localDate" | "timezone">, time: string): string | null {
  if (!/^\d{2}:\d{2}$/.test(time)) return null;
  try {
    return Temporal.PlainDate.from(line.localDate)
      .toZonedDateTime({ timeZone: line.timezone, plainTime: Temporal.PlainTime.from(time) })
      .toInstant().toString();
  } catch {
    return null;
  }
}

/** After a Yes, the item's revision changed; Undo and Other time send the newest one the screen knows. */
function revisionAfter(line: BriefMoveLine, ui: Readonly<Record<string, LineUi>>): string {
  return ui[line.proposalId]?.revision ?? line.expectedRevision;
}

function firstUseExplainer(kind: BriefMoveAnswerKind): string | null {
  const text = BRIEF_ANSWER_EXPLAINERS[kind];
  if (!text) return null;
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    const seen = new Set<string>(JSON.parse(storage.getItem(EXPLAINED_KEY) ?? "[]") as string[]);
    if (seen.has(kind)) return null;
    seen.add(kind);
    storage.setItem(EXPLAINED_KEY, JSON.stringify([...seen]));
    return text;
  } catch {
    return null;
  }
}

export function requestRefusal(error: unknown): BriefMoveRefusal {
  const code = error instanceof DailyBriefRequestError ? error.code : "advisor_unavailable";
  const message = noticeText(code === "offline" ? "brief-moves.request.offline"
    : code === "proposal_closed" ? "brief-moves.request.proposal-closed"
      : code === "proposal_not_found" ? "brief-moves.request.proposal-not-found"
        : code === "revision_changed" ? "brief-moves.request.revision-changed"
        : code === "rate_limited" ? "brief-moves.request.rate-limited"
          : code === "timeout" ? "brief-moves.request.timeout"
            : "brief-moves.request.failed");
  return { reason: code, message, alternatives: [], revision: null };
}

export function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}
