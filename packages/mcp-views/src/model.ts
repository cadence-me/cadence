/**
 * What every view's logic shares, free of any UI framework. It computes nothing about
 * tracking: it holds what a view tool returned and sends each write with the precondition
 * the displayed row carries (docs/qa/2026-11-26-mcp-apps-spike.md, "View contract").
 */
import {
  GRANTED_SCOPES_META_KEY,
  OCCURRENCES_WRITE_SCOPE,
  type Bridge,
  type ToolErrorBody,
  type ToolResult,
  type ViewToolName,
} from "./contract";
import { noticeAlert } from "./strings";
import type { ViewNotice } from "./words";

export type ViewState<Data> = Readonly<{
  phase: "loading" | "ready" | "unavailable";
  data: Data | null;
  /** null: the host passed no `_meta`, so the view shows controls and relies on the error. */
  canWrite: boolean | null;
  notice: ViewNotice | null;
  /** The item whose note save was refused by a conflict. Its saved note shows above the editor. */
  noteConflictFor: string | null;
  /** The item whose note was just saved or cleared, shown inline until the next action. */
  savedNote: Readonly<{ id: string; cleared: boolean }> | null;
}>;

/** What one view reads and how it names itself. */
export type ViewSource<Data> = Readonly<{
  /** How the model's context line names the view, for example "Cadence day view". */
  name: string;
  /** The scope the view's writes need. Defaults to `cadence.occurrences.write`. Null for a view that writes nothing. */
  writeScope?: string | null;
  /** The data in a tool result, or null when it holds none. */
  parse(value: unknown): Data | null;
  /** Reads again what the view shows. */
  reread(bridge: Bridge, data: Data | null): Promise<ToolResult>;
  /** Shown when a write was saved and the re-read failed. */
  reloadFailed: ViewNotice;
  /** The notice for a write a rule refused, with the server's words. A view without such a write omits it. */
  refused?(message: string): ViewNotice;
  /** The view after a saved write, when it shows the write's own result and needs no re-read. */
  afterSave?(data: Data, result: ToolResult): Data;
}>;

export function initialState<Data>(): ViewState<Data> {
  return { phase: "loading", data: null, canWrite: null, notice: null, noteConflictFor: null, savedNote: null };
}

/** The state without what the last action left on screen. */
export function clearedState<Data>(state: ViewState<Data>): ViewState<Data> {
  return { ...state, notice: null, noteConflictFor: null, savedNote: null };
}

export function toolError(result: ToolResult): ToolErrorBody | null {
  if (!result.isError) return null;
  return (result.structuredContent?.error as ToolErrorBody | undefined) ?? {};
}

/** Takes a view tool's result into the state. Returns null when the result holds no data. */
export function applyResult<Data>(source: ViewSource<Data>, state: ViewState<Data>, result: ToolResult): ViewState<Data> | null {
  const data = toolError(result) ? null : source.parse(result.structuredContent);
  if (!data) return null;
  const scopes = result._meta?.[GRANTED_SCOPES_META_KEY];
  const writeScope = source.writeScope === undefined ? OCCURRENCES_WRITE_SCOPE : source.writeScope;
  return {
    ...state,
    phase: "ready",
    data,
    canWrite: writeScope !== null && Array.isArray(scopes) ? scopes.includes(writeScope) : state.canWrite,
  };
}

/** The first result the host hands over. Without data the view says it could not load. */
export function receiveResult<Data>(source: ViewSource<Data>, state: ViewState<Data>, result: ToolResult): ViewState<Data> {
  const next = applyResult(source, state, result);
  if (next) return next;
  return state.data ? state : { ...state, phase: "unavailable" };
}

export type Write = Readonly<{
  tool: ViewToolName;
  /** The arguments, with the precondition read from the displayed item. */
  args: Readonly<Record<string, unknown>>;
  /** The one line the model receives after the write is saved. It never holds note text. */
  contextLine: string;
  /** Set when the write saves a note: the item that holds it, and whether it was cleared. */
  note?: Readonly<{ id: string; cleared: boolean }>;
  /**
   * Set when the write has no precondition to send. The writer reads the data again first,
   * and refuses the write as a conflict when this returns false.
   */
  stillApplies?(data: unknown): boolean;
  /** A key the server named for this write. Without it the writer makes one per action. */
  key?: string;
}>;

export type Outcome = "saved" | "conflict" | "rate_limited" | "reconnect" | "not_saved";
export type ActionResult<Data> = Readonly<{ state: ViewState<Data>; outcome: Outcome; retryAfterSeconds?: number; /** The server's code for a refusal that no retry can change. */ code?: string }>;

/** Errors after which the same call can never succeed, so its idempotency key is dropped. */
const FINAL_ERRORS = new Set(["conflict", "not_found", "invalid_state", "invalid_input", "idempotency_key_reused"]);
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** The state after a `rate_limited` refusal: the alert says how long the server asked to wait. */
export function rateLimited<Data>(state: ViewState<Data>, error: ToolErrorBody, alertFor: (seconds: number) => ViewNotice): ActionResult<Data> {
  const seconds = typeof error.retry_after_seconds === "number" ? Math.max(1, Math.ceil(error.retry_after_seconds)) : DEFAULT_RETRY_AFTER_SECONDS;
  return { state: { ...state, notice: alertFor(seconds) }, outcome: "rate_limited", retryAfterSeconds: seconds };
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `view-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function mentionsInsufficientScope(value: unknown): boolean {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  return /insufficient_scope|insufficient scope/i.test(text);
}

function resultErrorText(result: ToolResult): string {
  return (result.content ?? []).map((block) => block.text ?? "").join(" ");
}

export type Writer<Data> = (bridge: Bridge, state: ViewState<Data>, write: Write) => Promise<ActionResult<Data>>;

/**
 * Builds the function that sends a view's writes. It keeps one idempotency key per
 * pending action and reuses a key only to retry the same tool with the same arguments.
 */
export function createWriter<Data>(source: ViewSource<Data>, newKey: () => string = randomKey): Writer<Data> {
  const pendingKeys = new Map<string, string>();

  /** Reads what the view shows again. Returns null when the read failed. */
  const readAgain = async (bridge: Bridge, state: ViewState<Data>): Promise<ViewState<Data> | null> => {
    try {
      return applyResult(source, state, await source.reread(bridge, state.data));
    } catch {
      return null;
    }
  };

  /**
   * After a refusal that carries no code. A host built on the MCP SDK rejects on a 403
   * step-up challenge, VS Code Copilot may leave the call pending until it times out, a
   * denied approval may arrive the same way, and some hosts strip `structuredContent`.
   * The scopes of a new read decide. The key stays for an identical retry.
   */
  const afterUncodedRefusal = async (bridge: Bridge, state: ViewState<Data>, refusal: unknown): Promise<ActionResult<Data>> => {
    const reread = await readAgain(bridge, state);
    if (reread?.canWrite === false) return { state: reread, outcome: "reconnect" };
    const next = reread ?? state;
    if (reread?.canWrite !== true && mentionsInsufficientScope(refusal)) return { state: { ...next, canWrite: false }, outcome: "reconnect" };
    return { state: { ...next, notice: noticeAlert("day-view.not-saved") }, outcome: "not_saved" };
  };

  return async function performWrite(bridge, state, write) {
    let cleared = clearedState(state);
    const conflicted = (now: ViewState<Data>): ActionResult<Data> =>
      ({ state: { ...now, notice: noticeAlert("day-view.conflict"), noteConflictFor: write.note?.id ?? null }, outcome: "conflict" });
    if (write.stillApplies) {
      const fresh = await readAgain(bridge, cleared);
      if (!fresh) return { state: { ...cleared, notice: noticeAlert("day-view.not-saved") }, outcome: "not_saved" };
      if (!write.stillApplies(fresh.data)) return conflicted(fresh);
      cleared = fresh;
    }
    const signature = JSON.stringify([write.tool, write.args]);
    const key = write.key ?? pendingKeys.get(signature) ?? newKey();
    pendingKeys.set(signature, key);

    let result: ToolResult;
    try {
      result = await bridge.callTool(write.tool, { ...write.args, idempotency_key: key });
    } catch (caught) {
      return afterUncodedRefusal(bridge, cleared, caught);
    }

    const error = toolError(result);
    if (error?.code === "insufficient_scope") return { state: { ...cleared, canWrite: false }, outcome: "reconnect" };
    if (error?.code === "rate_limited") {
      return rateLimited(cleared, error, (seconds) => noticeAlert("day-view.rate-limited", { seconds }));
    }
    if (error && !error.code) return afterUncodedRefusal(bridge, cleared, resultErrorText(result));
    if (error?.code && !FINAL_ERRORS.has(error.code)) {
      return { state: { ...cleared, notice: noticeAlert("day-view.not-saved") }, outcome: "not_saved" };
    }

    pendingKeys.delete(signature);
    if (error) {
      const reread = (await readAgain(bridge, cleared)) ?? cleared;
      if (error.code !== "conflict") return { state: { ...reread, notice: noticeAlert("day-view.not-saved") }, outcome: "not_saved", code: error.code };
      // Never send the write again without a new click. A refused note save keeps the
      // person's draft open beside the note that is saved now.
      return conflicted(reread);
    }
    // A move or an opportunity a rule stops comes back as a normal result that says why. Nothing changed.
    const refusal = result.structuredContent?.outcome === "refused" ? result.structuredContent.refusal as { message?: unknown } | null : null;
    if (refusal && source.refused) {
      const reread = (await readAgain(bridge, cleared)) ?? cleared;
      const notice = typeof refusal.message === "string" ? source.refused(refusal.message) : noticeAlert("day-view.not-saved");
      return { state: { ...reread, notice }, outcome: "not_saved" };
    }

    await bridge.updateModelContext(write.contextLine).catch(() => undefined);
    if (source.afterSave && cleared.data) return { state: { ...cleared, data: source.afterSave(cleared.data, result) }, outcome: "saved" };
    const reread = await readAgain(bridge, cleared);
    if (!reread) return { state: { ...cleared, notice: source.reloadFailed }, outcome: "saved" };
    return { state: { ...reread, savedNote: write.note ?? null }, outcome: "saved" };
  };
}
