import { Temporal } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OccurrenceCommandLedger, OccurrenceRecord, OccurrenceStatusEventRecord } from "@cadence/core/data-store";
import {
  OccurrenceCommandConflict, applyOccurrenceStatusTransition as applyCoreStatus, createMemoryOccurrenceCommandLedger,
  startOccurrenceTimeSession as startCoreSession, stopOccurrenceTimeSession as stopCoreSession, updateOccurrenceNote as updateCoreNote,
} from "@cadence/core/services/occurrence.service";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import {
  createLocalOccurrenceStore, createLocalTimeTrackingStore, type LocalOccurrenceStorePort, type LocalTimeSessionRow,
} from "@cadence/local-runtime/occurrence-store";

// Ticket 408 (IOS-190c): the Occurrence command contract. The same scenarios run on the web path
// (lib/services/occurrence.service.ts over its repositories) and on the local-runtime path
// (packages/local-runtime/src/occurrence-store.ts over the local store), against one model of
// the stored state, and must end the same.

const OCCURRENCE_ID = "11111111-1111-4111-8111-111111111111";
const BEHAVIOR_ID = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const NOW = Temporal.Instant.from("2026-12-01T15:00:00Z");
const STALE_STATUS = "Occurrence status changed. Review the latest status and try again.";
const REUSED = "The mutation ID was already used for a different plan.";

/** The stored rows, shared by both paths' fakes; `writes` counts committed changes. */
class Stored {
  occurrence: OccurrenceRecord = {
    id: OCCURRENCE_ID, user_id: USER, behavior_id: BEHAVIOR_ID, behavior_configuration_event_id: null, behavior_schedule_slot_id: null,
    scheduled_for: "2026-12-01T14:00:00Z", local_date: "2026-12-01", schedule_kind: "time_window", schedule_preset: null,
    schedule_start_time: "09:00", schedule_end_time: null, schedule_range_identity: null, status: "unresolved", completed_at: null,
    status_marked_at: null, note: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  };
  events: OccurrenceStatusEventRecord[] = [];
  sessions: LocalTimeSessionRow[] = [];
  writes = 0;
  private ids = 0;
  id() { return `00000000-0000-4000-8000-${String(++this.ids).padStart(12, "0")}`; }
  latest() { return this.events.at(-1)?.id ?? null; }
  /** Runs once, right after the next read of the sessions: a change made between a read and the write. */
  afterSessionsRead: (() => void) | null = null;
  readSessions() {
    const rows = this.sessions.map((row) => ({ ...row }));
    const change = this.afterSessionsRead;
    this.afterSessionsRead = null;
    change?.();
    return rows;
  }

  transition(input: { expectedStatus: string; expectedLatestEventId: string | null; status: string; completedAt: string | null; statusMarkedAt: string | null;
    event: { id?: string; previousStatus?: string | null; status: string; statusSemantics?: string; status_semantics?: string } | null }) {
    if (input.expectedStatus !== this.occurrence.status || input.expectedLatestEventId !== this.latest()) throw new Error(STALE_STATUS);
    const statusChanged = input.status !== this.occurrence.status;
    this.occurrence = { ...this.occurrence, status: input.status, completed_at: input.completedAt, status_marked_at: input.statusMarkedAt };
    let statusEvent: OccurrenceStatusEventRecord | null = null;
    if (input.event) {
      statusEvent = { id: input.event.id ?? this.id(), user_id: USER, behavior_id: BEHAVIOR_ID, occurrence_id: OCCURRENCE_ID, local_date: "2026-12-01",
        timezone: "UTC", previous_status: input.expectedStatus, status: input.status, status_semantics: "explicit_user_mark", recorded_at: NOW.toString(),
        effective_at: NOW.toString(), revises_event_id: null, reason_code: null, source_capture_method: "manual_tap", source_confidence: "high",
        created_at: NOW.toString(), updated_at: NOW.toString() };
      this.events.push(statusEvent);
    }
    this.writes += 1;
    return { statusChanged, concurrentDuplicate: false, occurrence: this.occurrence, statusEvent };
  }

  note(expectedNote: string | null, note: string | null) {
    if (expectedNote !== this.occurrence.note) return null;
    this.occurrence = { ...this.occurrence, note };
    this.writes += 1;
    return this.occurrence;
  }

  start(session: Omit<LocalTimeSessionRow, "id"> & { id?: string }) {
    if (this.sessions.some((row) => row.stopped_at === null)) return null;
    const row = { ...session, id: session.id ?? this.id() } as LocalTimeSessionRow;
    this.sessions.push(row);
    this.writes += 1;
    return row;
  }

  stop(sessionId: string, stoppedAt: string) {
    const row = this.sessions.find((session) => session.id === sessionId && session.stopped_at === null);
    if (!row) return null;
    row.stopped_at = stoppedAt;
    this.writes += 1;
    return { ...row };
  }
}

let stored = new Stored();
beforeEach(() => { stored = new Stored(); });

// ---- The web path: lib/services/occurrence.service.ts over mocked repositories ------------------

vi.mock("@/lib/db/occurrences.repo", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/occurrences.repo")>(),
  getOccurrenceWithBehaviorTimezoneById: vi.fn(async () => ({ ...stored.occurrence, behavior: { timezone: "UTC" } })),
  getOccurrenceById: vi.fn(async () => stored.occurrence),
  updateOccurrenceNoteIfExpected: vi.fn(async (_client: unknown, input: { expectedNote: string | null; note: string | null }) => stored.note(input.expectedNote, input.note)),
}));
vi.mock("@/lib/db/occurrenceStatusEvents.repo", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/occurrenceStatusEvents.repo")>(),
  getLatestOccurrenceStatusEventForOccurrence: vi.fn(async () => stored.events.at(-1) ?? null),
  applyOccurrenceStatusTransitionRpc: vi.fn(async (_client: unknown, input: Parameters<Stored["transition"]>[0]) => stored.transition(input)),
}));
vi.mock("@/lib/db/behaviors.repo", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/behaviors.repo")>(),
  getBehaviorById: vi.fn(async () => ({ id: BEHAVIOR_ID, active: true, timezone: "UTC" })),
}));
vi.mock("@/lib/db/timeSessions.repo", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/timeSessions.repo")>(),
  listTimeSessionsForOccurrence: vi.fn(async () => stored.readSessions()),
  createRunningTimeSession: vi.fn(async (_client: unknown, row: { user_id: string; occurrence_id: string; behavior_id: string; started_at: string }) =>
    stored.start({ ...row, stopped_at: null, created_at: NOW.toString(), updated_at: NOW.toString() })),
  stopRunningTimeSession: vi.fn(async (_client: unknown, input: { sessionId: string; stoppedAt: string }) => stored.stop(input.sessionId, input.stoppedAt)),
}));

const web = await import("@/lib/services/occurrence.service");

// Ticket 414: the contract-binary run below gives the Mac's real adapters the real SQLite store.
const tauriBridge = vi.hoisted(() => ({ invoke: (command: string, args?: Record<string, unknown>): Promise<unknown> => Promise.reject(`No store for ${command} ${JSON.stringify(args)}.`) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => tauriBridge.invoke(command, args) }));
const SUPABASE = {} as never;

// ---- The local-runtime path: the runtime's stores over a model of the local store -------------

/** The Mac's outbox rule: a write id replays its first request, and refuses another. */
function localPort(): LocalOccurrenceStorePort {
  const outbox = new Map<string, { payload: string; result: unknown }>();
  const journaled = <I extends { mutationId: string; now: string }, R>(apply: (input: I) => R) => async (input: I): Promise<R> => {
    // The outbox compares the whole request; `now` is left out here so one test can replay at another instant.
    const payload = JSON.stringify(input, (key, item) => key === "now" ? undefined : item);
    const prior = outbox.get(input.mutationId);
    if (prior) { if (prior.payload !== payload) throw new Error(REUSED); return prior.result as R; }
    const result = apply(input);
    outbox.set(input.mutationId, { payload, result });
    return result;
  };
  return {
    readOccurrence: async () => stored.occurrence,
    readOccurrenceHistory: async () => ({ statusEvents: [...stored.events], timeSessions: stored.readSessions() }),
    readBehaviors: async () => [{ id: BEHAVIOR_ID, active: true, timezone: "UTC" }],
    applyStatusTransition: journaled((input) => stored.transition(input)),
    applyParentSlotStatusTransition: async () => { throw new Error("unused"); },
    applyMarkDetail: async () => { throw new Error("unused"); },
    updateOccurrenceNote: journaled((input) => stored.note(input.expectedNote, input.note)),
    startTimeSession: journaled((input) => stored.start(input.session)),
    stopTimeSession: journaled((input) => stored.stop(input.sessionId, input.stoppedAt)),
    resetTimeSessions: async () => { throw new Error("unused"); },
  };
}

type Path = {
  mark(input: { nextStatus: OccurrenceStatus; expectedStatus?: OccurrenceStatus; expectedLatestEventId?: string | null; commandId?: string }): Promise<unknown>;
  note(input: { expectedNote: string; note: string; commandId?: string }): Promise<unknown>;
  start(input: { expectedSessionId?: string | null; commandId?: string }): Promise<unknown>;
  stop(input: { expectedSessionId?: string | null; commandId?: string }): Promise<unknown>;
};

function webPath(ledger: OccurrenceCommandLedger): Path {
  return {
    mark: (input) => web.applyOccurrenceStatusTransition(SUPABASE, USER, { occurrenceId: OCCURRENCE_ID, now: NOW, ...input }, { ledger }),
    note: (input) => web.updateOccurrenceNote(SUPABASE, USER, { occurrenceId: OCCURRENCE_ID, ...input }, { ledger }),
    start: (input) => web.startOccurrenceTimeSession(SUPABASE, USER, { occurrenceId: OCCURRENCE_ID, now: NOW, ...input }, { ledger }),
    stop: (input) => web.stopOccurrenceTimeSession(SUPABASE, USER, { occurrenceId: OCCURRENCE_ID, now: NOW.add({ minutes: 5 }), ...input }, { ledger }),
  };
}

function localPath(ledger: OccurrenceCommandLedger, port = localPort()): Path {
  let ids = 100;
  const scope = (now: Temporal.Instant) => ({ port, crypto: { randomId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}` }, profileId: USER, now });
  return {
    mark: async (input) => (await applyCoreStatus(createLocalOccurrenceStore(scope(NOW)), { occurrenceId: OCCURRENCE_ID, now: NOW, ...input }, { ledger })).result,
    note: (input) => updateCoreNote(createLocalOccurrenceStore(scope(NOW)), { occurrenceId: OCCURRENCE_ID, ...input }, { ledger }),
    start: (input) => startCoreSession(createLocalTimeTrackingStore(scope(NOW), input.commandId), { occurrenceId: OCCURRENCE_ID, now: NOW, ...input }, { ledger }),
    stop: (input) => stopCoreSession(createLocalTimeTrackingStore(scope(NOW.add({ minutes: 5 })), input.commandId), { occurrenceId: OCCURRENCE_ID, now: NOW.add({ minutes: 5 }), ...input }, { ledger }),
  };
}

const COMMAND = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const conflictOf = async (operation: Promise<unknown>) => {
  const error = await operation.then(() => null, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(OccurrenceCommandConflict);
  const conflict = error as OccurrenceCommandConflict;
  return { code: conflict.code, message: conflict.message, expected: conflict.expected, actual: conflict.actual };
};

/** One scenario, returning what a caller sees at each step and the writes it caused. */
async function scenario(path: Path) {
  const steps: unknown[] = [];
  const record = (label: string, value: unknown) => steps.push({ label, value, writes: stored.writes });
  const first = await path.mark({ nextStatus: "completed", expectedStatus: "unresolved", expectedLatestEventId: null, commandId: COMMAND });
  record("mark", (first as { occurrence: OccurrenceRecord }).occurrence.status);
  const replayed = await path.mark({ nextStatus: "completed", expectedStatus: "unresolved", expectedLatestEventId: null, commandId: COMMAND });
  expect(replayed).toEqual(first);
  record("replay", stored.events.length);
  record("same id, other request", await conflictOf(path.mark({ nextStatus: "not_completed", expectedStatus: "unresolved", expectedLatestEventId: null, commandId: COMMAND })));
  record("stale status", await conflictOf(path.mark({ nextStatus: "not_completed", expectedStatus: "unresolved", commandId: OTHER })));
  const staleEvent = await conflictOf(path.mark({ nextStatus: "unresolved", expectedStatus: "completed", expectedLatestEventId: null }));
  record("stale latest event", { ...staleEvent, actual: staleEvent.actual === stored.latest() ? "the stored latest event" : staleEvent.actual });
  record("stale note", await conflictOf(path.note({ expectedNote: "Someone else's note", note: "Mine" })));
  record("note", ((await path.note({ expectedNote: "", note: "Mine", commandId: OTHER.replace("5555-4", "6666-4") })) as OccurrenceRecord).note);
  record("stale session (none running)", await conflictOf(path.start({ expectedSessionId: "77777777-7777-4777-8777-777777777777" })));
  record("start", ((await path.start({ expectedSessionId: null })) as { changed: boolean }).changed);
  const running = stored.sessions[0]!.id;
  record("stale session (another running)", await conflictOf(path.stop({ expectedSessionId: "77777777-7777-4777-8777-777777777777" })));
  record("stop", ((await path.stop({ expectedSessionId: running })) as { changed: boolean }).changed);
  return { steps: JSON.parse(JSON.stringify(steps, (key, value) => key === "actual" && Array.isArray(value) ? value.length : value)) as unknown[], writes: stored.writes };
}

describe("the Occurrence command contract (Ticket 408, IOS-190c)", () => {
  it("replays a command id once, refuses its reuse, and refuses every stale expectation without writing, on the web and the local runtime alike", async () => {
    const onWeb = await scenario(webPath(createMemoryOccurrenceCommandLedger()));
    stored = new Stored();
    const onLocal = await scenario(localPath(createMemoryOccurrenceCommandLedger()));
    expect(onLocal).toEqual(onWeb);
    expect(onWeb.writes).toBe(4);
    expect(onWeb.steps).toEqual([
      { label: "mark", value: "completed", writes: 1 },
      { label: "replay", value: 1, writes: 1 },
      { label: "same id, other request", value: expect.objectContaining({ code: "command_reused", message: REUSED }), writes: 1 },
      { label: "stale status", value: { code: "status_changed", message: STALE_STATUS, expected: "unresolved", actual: "completed" }, writes: 1 },
      { label: "stale latest event", value: { code: "latest_event_changed", message: STALE_STATUS, expected: null, actual: "the stored latest event" }, writes: 1 },
      { label: "stale note", value: expect.objectContaining({ code: "note_changed", message: "This note changed elsewhere. Review the latest note before saving again." }), writes: 1 },
      { label: "note", value: "Mine", writes: 2 },
      { label: "stale session (none running)", value: expect.objectContaining({ code: "session_changed", actual: null }), writes: 2 },
      { label: "start", value: true, writes: 3 },
      { label: "stale session (another running)", value: expect.objectContaining({ code: "session_changed", actual: 1 }), writes: 3 },
      { label: "stop", value: true, writes: 4 },
    ]);
  });

  it("a conflict is still an Error with the existing text, so today's callers show it unchanged", async () => {
    const error = await applyCoreStatus(createLocalOccurrenceStore({ port: localPort(), crypto: { randomId: () => COMMAND }, profileId: USER, now: NOW }),
      { occurrenceId: OCCURRENCE_ID, expectedStatus: "completed", nextStatus: "unresolved", now: NOW }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(STALE_STATUS);
  });

  it("a store's own stale refusal (a change between the read and the commit) is a typed conflict too", async () => {
    const port = localPort();
    const racing: LocalOccurrenceStorePort = { ...port, applyStatusTransition: async (input) => {
      stored.transition({ ...input, expectedStatus: "unresolved", expectedLatestEventId: null, status: "not_completed", event: { status: "not_completed" } });
      return port.applyStatusTransition(input);
    } };
    const conflict = await conflictOf(applyCoreStatus(createLocalOccurrenceStore({ port: racing, crypto: { randomId: () => COMMAND }, profileId: USER, now: NOW }),
      { occurrenceId: OCCURRENCE_ID, nextStatus: "completed", now: NOW }));
    expect(conflict).toMatchObject({ code: "status_changed", message: STALE_STATUS });
    expect(stored.occurrence.status).toBe("not_completed");
  });

  it("a session that replaced the expected one between the check and the write is a conflict, never the session written", async () => {
    const SEEN = "88888888-8888-4888-8888-888888888888";
    const row = (id: string) => ({ id, user_id: USER, occurrence_id: OCCURRENCE_ID, behavior_id: BEHAVIOR_ID, started_at: NOW.toString(),
      stopped_at: null, created_at: NOW.toString(), updated_at: NOW.toString() }) as LocalTimeSessionRow;
    const run = async (path: Path) => {
      // Stop: the caller saw SEEN running; another device stops it and starts another before the write.
      stored.start(row(SEEN));
      stored.afterSessionsRead = () => { stored.stop(SEEN, NOW.toString()); stored.start(row("99999999-9999-4999-8999-999999999999")); };
      const stop = await conflictOf(path.stop({ expectedSessionId: SEEN }));
      const afterStop = { writes: stored.writes, running: stored.sessions.filter((session) => session.stopped_at === null).map((session) => session.id) };
      // Start: the caller saw a session running; it stops before the write, so nothing is started.
      stored.afterSessionsRead = () => { stored.stop("99999999-9999-4999-8999-999999999999", NOW.toString()); };
      const running = stored.sessions.find((session) => session.stopped_at === null)!.id;
      const start = await conflictOf(path.start({ expectedSessionId: running }));
      return { stop, afterStop, start, writes: stored.writes, sessions: stored.sessions.length };
    };
    const onWeb = await run(webPath(createMemoryOccurrenceCommandLedger()));
    stored = new Stored();
    const onLocal = await run(localPath(createMemoryOccurrenceCommandLedger()));
    expect(onLocal).toEqual(onWeb);
    expect(onWeb).toEqual({
      stop: expect.objectContaining({ code: "session_changed", expected: SEEN, actual: ["99999999-9999-4999-8999-999999999999"] }),
      afterStop: { writes: 3, running: ["99999999-9999-4999-8999-999999999999"] },
      start: expect.objectContaining({ code: "session_changed", expected: "99999999-9999-4999-8999-999999999999", actual: null }),
      writes: 4, sessions: 2,
    });
  });

  it("on the Mac, the command id is the write's id: a write whose record was lost (a quit between the write and the record) is refused by the store on replay, never applied twice", async () => {
    const port = localPort();
    await localPath(createMemoryOccurrenceCommandLedger(), port).mark({ nextStatus: "completed", expectedStatus: "unresolved", commandId: COMMAND });
    expect(stored.writes).toBe(1);
    const restarted = localPath(createMemoryOccurrenceCommandLedger(), port);
    // No expectation given, so only the write id stops the second write.
    await expect(conflictOf(restarted.mark({ nextStatus: "completed", commandId: COMMAND }))).resolves.toMatchObject({ code: "command_reused" });
    expect(stored.writes).toBe(1);
  });

  it("two concurrent calls with one command id make one write and get one outcome", async () => {
    const ledger = createMemoryOccurrenceCommandLedger();
    const path = localPath(ledger);
    const [left, right] = await Promise.all([
      path.mark({ nextStatus: "completed", commandId: COMMAND }),
      path.mark({ nextStatus: "completed", commandId: COMMAND }),
    ]);
    expect(right).toEqual(left);
    expect(stored.writes).toBe(1);
    expect(ledger.size).toBe(1);
  });

  it("rejects mismatched concurrent reuse of an in-flight command id with command_reused instead of inheriting the first caller's failure (Ticket 433)", async () => {
    let releaseRead!: () => void;
    const baseLedger = createMemoryOccurrenceCommandLedger();
    const slowLedger = {
      read: async (commandId: string) => {
        await new Promise<void>((resolve) => { releaseRead = resolve; });
        return baseLedger.read(commandId);
      },
      record: baseLedger.record,
    };
    const path = localPath(slowLedger);
    // Caller 1 will fail with status_changed (expectedStatus is "completed", stored is "unresolved").
    const first = conflictOf(path.mark({ expectedStatus: "completed", nextStatus: "not_completed", commandId: COMMAND }));
    // Concurrent caller 2 reuses the same commandId with a different request -> immediately command_reused.
    const second = conflictOf(path.mark({ expectedStatus: "unresolved", nextStatus: "completed", commandId: COMMAND }));
    await expect(second).resolves.toMatchObject({ code: "command_reused", message: REUSED });
    releaseRead();
    await expect(first).resolves.toMatchObject({ code: "status_changed" });
    expect(stored.writes).toBe(0);
  });

  it("without a command id or a ledger, today's behaviour is unchanged: every call plans against the stored state", async () => {
    const path = localPath(createMemoryOccurrenceCommandLedger());
    await path.mark({ nextStatus: "completed" });
    await path.mark({ nextStatus: "not_completed" });
    expect(stored.occurrence.status).toBe("not_completed");
    expect(stored.writes).toBe(2);
  });
});

// ---- Ticket 414: the store keeps the ledger (the contract binary) ------------------------------
// The Mac's own entry points (`markLocalOccurrence`, `localOccurrenceLedger`) over the
// `local-store-contract` binary. A restart kills it (SIGKILL) and starts it over the same file.

describe.skipIf(!process.env.CADENCE_SQLITE_CONTRACT)("the Occurrence command ledger against the real store (Ticket 414)", () => {
  let mac: import("./helpers/sync-chaos/mac-store").MacStore | null = null;
  afterEach(async () => { await mac?.destroy(); mac = null; });
  const AT = Temporal.Instant.from("2026-08-30T12:00:00Z");

  async function macWithOccurrence() {
    const [{ MacStore }, { localCommand }, { createLocalBehaviorStore }, { createBehavior }, { loadLocalTimeline }] = await Promise.all([
      import("./helpers/sync-chaos/mac-store"), import("../apps/desktop/src/local-store"),
      import("../apps/desktop/src/local-behavior.service"), import("@cadence/core/services/behavior.service"), import("../apps/desktop/src/local-timeline.service"),
    ]);
    mac = new MacStore("ledger");
    await mac.create();
    const store = mac;
    tauriBridge.invoke = (command, args) => store.invoke(command, args);
    const profile = await localCommand("readProfile", {});
    await createBehavior(createLocalBehaviorStore(profile.id, AT), { userId: profile.id, timezone: profile.timezone, recordedAt: AT.toString(), values: {
      title: "Ledger walk", description: null, categoryId: null, recurrenceRule: { frequency: "daily", interval: 1 }, scheduledTime: "09:00",
      schedules: [{ recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0, timeEntries: [{ kind: "exact", preset: null, startTime: "09:00", endTime: null, sortOrder: 0 }] }],
      browserReminderEnabled: false, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true,
    } });
    const occurrence = (await loadLocalTimeline(7, AT)).timeline.daySections[0].occurrences[0];
    const events = async () => (await localCommand("readOccurrenceHistory", { profileId: profile.id, occurrenceIds: [occurrence.id] })).statusEvents.length;
    return { store, profileId: profile.id, occurrenceId: occurrence.id, events, invoke: tauriBridge.invoke };
  }

  /** The native calls a step makes: a replay the store's ledger answers reads it and writes nothing. */
  async function calls<T>(step: () => Promise<T>) {
    const seen: string[] = [];
    const forward = tauriBridge.invoke;
    tauriBridge.invoke = (command, args) => {
      seen.push(command === "local_store" ? String((args?.request as { operation?: unknown }).operation) : command);
      return forward(command, args);
    };
    try { return { result: await step(), seen }; } finally { tauriBridge.invoke = forward; }
  }
  const codeOf = (failure: unknown) => (failure as { code?: unknown }).code;

  it("after a restart a replay returns the original outcome", async () => {
    const { store, profileId, occurrenceId, events, invoke } = await macWithOccurrence();
    const { markLocalOccurrence } = await import("../apps/desktop/src/local-occurrence.service");
    const command = { occurrenceId, expectedStatus: "unresolved" as const, nextStatus: "completed" as const, commandId: COMMAND };
    const first = await markLocalOccurrence(profileId, command, AT);
    expect(await events()).toBe(1);
    // Quit and reopen: the store process dies and starts again over the same file.
    await store.crash();
    // The replay is a minute later, so the store would refuse a second write of the id: only the ledger answers it.
    const replay = await calls(() => markLocalOccurrence(profileId, command, AT.add({ minutes: 1 })));
    expect(replay.result).toEqual(first);
    expect(replay.seen).toEqual(["occurrence_command_read"]);
    expect(await events()).toBe(1);
    await expect(invoke("occurrence_command_read", { commandId: COMMAND })).resolves.toMatchObject({ operation: "occurrence_status", requestFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The same id with another request is still a reuse.
    const reused = await markLocalOccurrence(profileId, { ...command, nextStatus: "not_completed" }, AT).catch((failure: unknown) => failure);
    expect(codeOf(reused)).toBe("command_reused");
    expect(await events()).toBe(1);
  });

  it("a quit between the write and its record: after the restart the replay is refused by the outbox, never applied twice", async () => {
    const { store, profileId, occurrenceId, events, invoke } = await macWithOccurrence();
    const { markLocalOccurrence } = await import("../apps/desktop/src/local-occurrence.service");
    const command = { occurrenceId, expectedStatus: "unresolved" as const, nextStatus: "completed" as const, commandId: COMMAND };
    store.failNext({ target: "occurrence_command_record", phase: "before", crash: true });
    await expect(markLocalOccurrence(profileId, command, AT)).rejects.toMatch("Injected native fault before occurrence_command_record");
    expect(await events()).toBe(1);
    await expect(invoke("occurrence_command_read", { commandId: COMMAND })).resolves.toBeNull();
    await store.crash();
    // No expectation given, so only the write id stops the second write.
    const replay = await markLocalOccurrence(profileId, { ...command, expectedStatus: undefined as never }, AT.add({ minutes: 1 })).catch((failure: unknown) => failure);
    expect(codeOf(replay)).toBe("command_reused");
    expect(await events()).toBe(1);
  });
});
