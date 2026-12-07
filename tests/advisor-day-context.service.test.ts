import { readFile } from "node:fs/promises";
import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn());
const repo = vi.hoisted(() => ({
  readAdvisorProfileTimezone: vi.fn(),
  readAdvisorCadenceSnapshot: vi.fn(),
  readAdvisorCadenceRevision: vi.fn(),
}));
const admission = vi.hoisted(() => ({
  acquireAdvisorDayContextRead: vi.fn(),
  releaseAdvisorDayContextRead: vi.fn(),
}));
const calendar = vi.hoisted(() => ({
  getCalendarEventsForAdvisor: vi.fn(),
  getCalendarConnection: vi.fn(),
  getCalendarEvents: vi.fn(),
}));

const connectors = vi.hoisted(() => ({
  getOutlookCalendarEventsForCaller: vi.fn(),
  getOutlookCalendarConnection: vi.fn(),
  getHevyActivities: vi.fn(),
  getConnectorConnection: vi.fn(),
  getIcloudCalendarEventsForCaller: vi.fn(),
  getIcloudCalendarConnection: vi.fn(),
}));

vi.mock("../lib/services/outlook-calendar.service", () => ({
  getOutlookCalendarEventsForCaller: connectors.getOutlookCalendarEventsForCaller,
  getOutlookCalendarConnection: connectors.getOutlookCalendarConnection,
}));
vi.mock("../lib/services/hevy.service", () => ({ getHevyActivities: connectors.getHevyActivities }));
vi.mock("../lib/services/icloud-calendar.service", () => ({
  getIcloudCalendarEventsForCaller: connectors.getIcloudCalendarEventsForCaller,
  getIcloudCalendarConnection: connectors.getIcloudCalendarConnection,
}));
vi.mock("../lib/services/connector-credentials", () => ({ getConnectorConnection: connectors.getConnectorConnection }));
const sourceMatches = vi.hoisted(() => ({ listConnectorMarkedOccurrenceIds: vi.fn() }));
vi.mock("../lib/db/sourceMatches.repo", () => sourceMatches);
vi.mock("../lib/db/advisor-context.repo", () => repo);
vi.mock("../lib/db/advisor-read-admission.repo", () => admission);
vi.mock("../lib/services/google-calendar.service", () => calendar);
vi.mock("@/lib/supabase/server", () => ({ createClient }));

import type { FixtureSnapshot } from "./helpers/connector-day-context";
import {
  AdvisorDayContextServiceError,
  readAdvisorDayContext,
  readAdvisorDayContexts,
  type AdvisorAuthorizationFence,
} from "../lib/services/advisor-day-context.service";
import { projectAdvisorCadenceSource } from "@cadence/core/services/advisor-day-context";
import { DELETE, GET, PATCH, POST, PUT } from "../app/api/advisor/day-context/route";

const user = { id: "owner-1" } as never;
const client = {} as never;
const authorization: AdvisorAuthorizationFence = {
  userId: "owner-1",
  clientId: "daily-brief",
  accountRef: "account_ref",
  grantGeneration: 2,
  grantExpiresAt: "2026-09-20T00:00:00Z",
  behaviorIds: ["behavior-1"],
  calendar: null,
};
const snapshot = {
  timezone: "America/New_York",
  profileUpdatedAt: "2026-09-19T11:00:00Z",
  observedAt: "2026-09-19T12:00:01Z",
  revision: "revision-1",
  behaviors: [{ id: "behavior-1", title: "Walk", defaultDurationMinutes: 20, currentConfigurationEventId: null, updatedAt: "2026-09-19T11:00:00Z", endDate: null }],
  occurrences: [{ id: "occurrence-1", behaviorId: "behavior-1", behaviorConfigurationEventId: null, scheduledFor: "2026-09-19T16:30:00Z", localDate: "2026-09-19", scheduleKind: "exact", scheduleStartTime: "12:30:00", scheduleEndTime: null, status: "unresolved", updatedAt: "2026-09-19T11:00:00Z" }],
  historyOccurrences: [],
  historySessions: [],
  syncState: { timezone: "America/New_York", last_synced_local_date: "2026-09-19", synced_through_local_date: "2026-09-19", last_successful_sync_at: "2026-09-19T11:59:00Z", stale: false, stale_reason: null, state_version: 1, updated_at: "2026-09-19T11:59:00Z" },
  staleConfigurationCount: 0,
};
const NOW = Temporal.Instant.from("2026-09-19T12:00:02Z");
type ReadInput = Parameters<typeof readAdvisorDayContext>[0];
type ReadsInput = Parameters<typeof readAdvisorDayContexts>[0];
/** One fenced read; `auth` sets both the fence and its revalidation. */
function input({ auth = authorization, ...extra }: Partial<ReadInput | ReadsInput> & { auth?: AdvisorAuthorizationFence } = {}) {
  return { caller: { client, user }, authorization: auth, revalidateAuthorization: async () => auth,
    includeGoogleCalendar: false, opaqueRefKey: "k".repeat(32), now: NOW, ...extra } as unknown as ReadInput & ReadsInput;
}
const readOne = (extra: Partial<ReadInput> & { auth?: AdvisorAuthorizationFence } = {}) => readAdvisorDayContext(input(extra));
const readMany = (extra: Partial<ReadsInput> & { auth?: AdvisorAuthorizationFence } = {}) => readAdvisorDayContexts(input(extra));
const withSnapshot = (extra: Record<string, unknown>) => repo.readAdvisorCadenceSnapshot.mockResolvedValue({ ...snapshot, ...extra });
const twoBehaviors = () => [snapshot.behaviors[0], { ...snapshot.behaviors[0], id: "behavior-2", title: "Read", defaultDurationMinutes: null }];
const expanded = { ...authorization, behaviorIds: ["behavior-1", "behavior-2"] };

const leaseAllowed = () => {
  admission.acquireAdvisorDayContextRead.mockResolvedValue({ allowed: true, leaseToken: "14600000-0000-4000-8000-000000000001" });
  admission.releaseAdvisorDayContextRead.mockResolvedValue(true);
};
beforeEach(() => {
  vi.clearAllMocks();
  repo.readAdvisorProfileTimezone.mockResolvedValue("America/New_York");
  repo.readAdvisorCadenceSnapshot.mockResolvedValue(snapshot);
  repo.readAdvisorCadenceRevision.mockResolvedValue("revision-1");
  leaseAllowed();
  sourceMatches.listConnectorMarkedOccurrenceIds.mockResolvedValue(new Set());
});

async function calendarFixture() {
  return JSON.parse(await readFile(new URL("./fixtures/external-event-snapshot.valid.json", import.meta.url), "utf8"));
}
const calendarFence = (connectionGeneration: number) => ({ ...authorization, calendar: { calendarIds: ["calendar-1"], connectionGeneration, selectionRevision: 2 } });

describe("advisor day-context service", () => {
  it("returns one validated read-only day without invoking Calendar or mutation owners", async () => {
    const times = ["2026-09-19T12:00:00Z", "2026-09-19T12:00:02Z"].map(Temporal.Instant.from);
    const result = await readOne({ now: undefined, clock: () => times.shift() ?? NOW });

    expect(result).toMatchObject({ version: "1.0", accountRef: "account_ref", localDate: "2026-09-19", status: "complete", authority: "read_only" });
    expect(result.connectors).toEqual([{ source: "google_calendar", state: "not_requested" }]);
    expect(result.cadence.occurrences[0]).toMatchObject({ title: "Walk", duration: { source: "behavior_default", seconds: 1200 } });
    expect(result.cadence.history).toEqual({
      lookbackDays: 90, startLocalDate: "2026-06-21", endLocalDateExclusive: "2026-09-19", completeness: "complete", reason: null,
      behaviors: [{ behaviorRef: expect.stringMatching(/^behavior_/), completedCount: 0, notCompletedCount: 0, unresolvedCount: 0 }],
    });
    expect(result.cadence.occurrences[0]?.ref).not.toContain("occurrence-1");
    expect(calendar.getCalendarEventsForAdvisor).not.toHaveBeenCalled();
    expect(admission.releaseAdvisorDayContextRead).toHaveBeenCalledOnce();
  });

  it("denies missing Calendar disclosure permission before admission or source reads", async () => {
    await expect(readOne({ includeGoogleCalendar: true, now: Temporal.Instant.from("2026-09-19T12:00:00Z") })).rejects.toMatchObject({ code: "access_denied" });
    expect(admission.acquireAdvisorDayContextRead).not.toHaveBeenCalled();
    expect(repo.readAdvisorProfileTimezone).not.toHaveBeenCalled();
  });

  it("rejects stale coverage without generating Occurrences or archiving Behaviors", async () => {
    withSnapshot({ syncState: { ...snapshot.syncState, stale: true, stale_reason: "behavior_changed" } });
    await expect(readOne({ now: Temporal.Instant.from("2026-09-19T12:00:00Z") }))
      .rejects.toMatchObject({ code: "context_incomplete", recovery: expect.stringContaining("Save timezone") });
    expect(repo.readAdvisorCadenceRevision).not.toHaveBeenCalled();
    expect(admission.releaseAdvisorDayContextRead).toHaveBeenCalledOnce();
  });

  it.each([null, "previous-configuration"])("accepts preserved occurrence lineage %s after a fully fenced sync", async (lineage) => {
    withSnapshot({
      behaviors: [{ ...snapshot.behaviors[0], currentConfigurationEventId: "current-configuration" }],
      occurrences: [{ ...snapshot.occurrences[0], behaviorConfigurationEventId: lineage, scheduledFor: "2026-09-19T11:00:00Z", scheduleStartTime: "07:00:00" }],
      staleConfigurationCount: 1,
    });
    const result = await readOne();
    expect(result.cadence.occurrences).toHaveLength(1);
    expect(result.cadence.occurrences[0]).toMatchObject({ status: "unresolved" });
    expect(repo.readAdvisorCadenceRevision).toHaveBeenCalledOnce();
  });

  it("times out a hung final authorization check and releases only after the work settles", async () => {
    let finish!: (value: AdvisorAuthorizationFence) => void;
    const revalidation = new Promise<AdvisorAuthorizationFence>((resolve) => { finish = resolve; });
    const read = readOne({ revalidateAuthorization: () => revalidation, deadlineMs: 5 });
    await expect(read).rejects.toMatchObject({ code: "timeout" });
    expect(admission.releaseAdvisorDayContextRead).not.toHaveBeenCalled();
    finish(authorization);
    await vi.waitFor(() => expect(admission.releaseAdvisorDayContextRead).toHaveBeenCalledOnce());
  });

  it("fails when authorization changes before release", async () => {
    const changed = { ...authorization, grantGeneration: 3 };
    await expect(readOne({ revalidateAuthorization: async () => changed })).rejects.toBeInstanceOf(AdvisorDayContextServiceError);
  });

  it("does not delay the validated response on lease cleanup", async () => {
    admission.releaseAdvisorDayContextRead.mockImplementationOnce(() => new Promise(() => undefined));
    const result = await readOne({ deadlineMs: 20 });
    expect(result.authority).toBe("read_only");
    expect(admission.releaseAdvisorDayContextRead).toHaveBeenCalledOnce();
  });

  it("returns unknown for capped history while preserving explicit defaults", async () => {
    withSnapshot({
      behaviors: twoBehaviors(),
      occurrences: [snapshot.occurrences[0], { ...snapshot.occurrences[0], id: "occurrence-2", behaviorId: "behavior-2", scheduledFor: "2026-09-19T17:30:00Z" }],
      historyOccurrences: Array.from({ length: 10_001 }, (_, index) => ({ id: `history-${index}`, behaviorId: "behavior-2", localDate: "2026-09-18", status: "completed" })),
    });
    const [result, short] = await readMany({ auth: expanded, historyDays: [90, 30] });
    const durations = (context: typeof result) => context.cadence.occurrences.map(({ duration }) => duration);
    expect(durations(result)).toEqual([
      expect.objectContaining({ kind: "known", source: "behavior_default" }),
      expect.objectContaining({ kind: "unknown", reason: "history_limit_exceeded" }),
    ]);
    const unknownCounts = { completedCount: null, notCompletedCount: null, unresolvedCount: null };
    expect(result.cadence.history).toMatchObject({ completeness: "unknown", reason: "history_limit_exceeded", behaviors: [unknownCounts, unknownCounts] });
    expect(short.cadence.history).toMatchObject({ completeness: "unknown", reason: "history_limit_exceeded" });
    expect(durations(short)).toEqual(durations(result));
    expect(repo.readAdvisorCadenceSnapshot).toHaveBeenCalledOnce();
  });

  it("counts every manual status per Behavior and includes zero histories", async () => {
    withSnapshot({
      behaviors: twoBehaviors(),
      historyOccurrences: (["completed", "not_completed", "unresolved"] as const).map((status, index) => ({ id: `history-${index + 1}`, behaviorId: "behavior-1", localDate: `2026-09-1${6 + index}`, status })),
    });
    const result = await readOne({ auth: expanded });
    expect(result.cadence.history.behaviors).toEqual([
      expect.objectContaining({ completedCount: 1, notCompletedCount: 1, unresolvedCount: 1 }),
      expect.objectContaining({ completedCount: 0, notCompletedCount: 0, unresolvedCount: 0 }),
    ]);
  });

  it("filters a shorter history before aggregation while retaining 90 days for duration estimates", async () => {
    const old = ["2026-08-20", "2026-08-21", "2026-08-22"];
    withSnapshot({
      behaviors: [{ ...snapshot.behaviors[0], defaultDurationMinutes: null }],
      historyOccurrences: [
        { id: "recent", behaviorId: "behavior-1", localDate: "2026-09-18", status: "not_completed" },
        ...old.map((localDate, index) => ({ id: `old-${index}`, behaviorId: "behavior-1", localDate, status: "completed" })),
      ],
      historySessions: old.map((_localDate, index) => ({ id: `session-${index}`, occurrenceId: `old-${index}`, behaviorId: "behavior-1",
        startedAt: `2026-08-${20 + index}T12:00:00Z`, stoppedAt: `2026-08-${20 + index}T12:20:00Z` })),
    });
    const result = await readOne({ includeRecordedElapsedDurations: true, historyDays: 7 });
    for (const read of [repo.readAdvisorCadenceSnapshot, repo.readAdvisorCadenceRevision]) {
      expect(read).toHaveBeenCalledWith(client, expect.objectContaining({ historyStartLocalDate: "2026-06-21" }));
    }
    expect(result.cadence.history).toMatchObject({ lookbackDays: 7, startLocalDate: "2026-09-12", endLocalDateExclusive: "2026-09-19",
      behaviors: [{ completedCount: 0, notCompletedCount: 1, unresolvedCount: 0 }] });
    expect(result.cadence.occurrences[0]?.duration).toMatchObject({ kind: "known", sampleCount: 3, lookbackDays: 90 });
    expect(result.cadence.occurrences[0]?.durationCandidates).toMatchObject({ configuredDefault: null, historicalAverage: { kind: "known", sampleCount: 3, lookbackDays: 90 } });
    expect(result.cadence.recordedElapsedDurations).toHaveLength(3);
  });

  it("projects 90-day and 30-day aggregation windows from one raw snapshot", async () => {
    withSnapshot({ historyOccurrences: [
      { id: "old", behaviorId: "behavior-1", localDate: "2026-07-01", status: "completed" },
      { id: "recent", behaviorId: "behavior-1", localDate: "2026-09-18", status: "not_completed" },
    ] });
    const contexts = await readMany({ historyDays: [90, 30] });
    expect(repo.readAdvisorCadenceSnapshot).toHaveBeenCalledOnce();
    expect(repo.readAdvisorCadenceRevision).toHaveBeenCalledOnce();
    expect(contexts.map((context) => context.cadence.history.behaviors[0])).toEqual([
      expect.objectContaining({ completedCount: 1, notCompletedCount: 1 }),
      expect.objectContaining({ completedCount: 0, notCompletedCount: 1 }),
    ]);
    expect(new Set(contexts.map((context) => context.snapshotId)).size).toBe(1);
    expect(new Set(contexts.map((context) => context.cadence.revision)).size).toBe(1);
    expect(contexts[0]?.cadence.occurrences[0]?.duration).toEqual(contexts[1]?.cadence.occurrences[0]?.duration);
  });

  it("honors caller cancellation before admission", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readMany({ historyDays: [90, 30], signal: controller.signal })).rejects.toMatchObject({ code: "timeout" });
    expect(admission.acquireAdvisorDayContextRead).not.toHaveBeenCalled();
  });

  it("allows two configurations to share the same bounded history window", async () => {
    expect(await readMany({ historyDays: [30, 30] })).toHaveLength(2);
    expect(repo.readAdvisorCadenceSnapshot).toHaveBeenCalledOnce();
  });

  it.each([0, 91, 1.5])("rejects invalid historyDays %s before source reads", async (historyDays) => {
    await expect(readOne({ historyDays })).rejects.toMatchObject({ code: "invalid_request" });
    expect(admission.acquireAdvisorDayContextRead).not.toHaveBeenCalled();
    expect(repo.readAdvisorProfileTimezone).not.toHaveBeenCalled();
  });

  it("keeps complete status counts when only duration sessions reach their cap", async () => {
    withSnapshot({
      historyOccurrences: [{ id: "history-1", behaviorId: "behavior-1", localDate: "2026-09-18", status: "completed" }],
      historySessions: Array.from({ length: 20_001 }, (_, index) => ({ id: `session-${index}`, occurrenceId: "history-1", behaviorId: "behavior-1",
        startedAt: "2026-09-18T12:00:00Z", stoppedAt: "2026-09-18T12:05:00Z" })),
    });
    expect((await readOne()).cadence.history).toMatchObject({ completeness: "complete", behaviors: [{ completedCount: 1, notCompletedCount: 0, unresolvedCount: 0 }] });
  });

  it("rejects changed Cadence revisions and occurrence record overflow", async () => {
    repo.readAdvisorCadenceRevision.mockResolvedValueOnce("revision-2");
    await expect(readOne()).rejects.toMatchObject({ code: "context_changed" });
    const pad = (value: number) => String(value).padStart(2, "0");
    withSnapshot({ occurrences: Array.from({ length: 201 }, (_, index) => ({ ...snapshot.occurrences[0], id: `occurrence-${index}`,
      scheduledFor: `2026-09-19T${pad(12 + Math.floor(index / 60))}:${pad(index % 60)}:00Z` })) });
    await expect(readOne()).rejects.toMatchObject({ code: "context_limit_exceeded" });
  });

  it("domains opaque references by client", async () => {
    const read = (clientId: string) => readOne({ auth: { ...authorization, clientId } });
    const [first, second] = await Promise.all([read("daily-brief-a"), read("daily-brief-b")]);
    expect(first.cadence.occurrences[0]?.ref).not.toBe(second.cadence.occurrences[0]?.ref);
    expect(first.snapshotId).not.toBe(second.snapshotId);
  });

  it("reuses one separately authorized Calendar snapshot across history windows", async () => {
    const calendarSnapshot = await calendarFixture();
    Object.assign(calendarSnapshot.requestedRange, { startLocalDate: "2026-09-19", endLocalDate: "2026-09-19" });
    calendarSnapshot.fetchedAt = calendarSnapshot.freshness.refreshedAt = "2026-09-19T12:00:01Z";
    calendarSnapshot.events = [];
    calendarSnapshot.coverage = [{ calendarId: "calendar-1", startLocalDate: "2026-09-19", endLocalDate: "2026-09-19", paginationComplete: true, itemCount: 0 }];
    const auth = calendarFence(calendarSnapshot.connectionGeneration);
    calendar.getCalendarEventsForAdvisor.mockResolvedValue({ result: { ok: true, snapshot: calendarSnapshot }, connection: { selectionRevision: 2 } });
    calendar.getCalendarConnection.mockResolvedValue({ status: "connected", generation: calendarSnapshot.connectionGeneration, selectionRevision: 2 });

    const contexts = await readMany({ auth, includeGoogleCalendar: true, historyDays: [90, 30] });
    expect(calendar.getCalendarEventsForAdvisor).toHaveBeenCalledOnce();
    expect(contexts[0]?.connectors).toEqual(contexts[1]?.connectors);
    // AI MCP grant: re-verifies the dedicated agent connection.
    expect(calendar.getCalendarConnection).toHaveBeenCalledWith({ client, user }, "agent");
    calendar.getCalendarConnection.mockResolvedValue({ status: "reconnect_required", generation: calendarSnapshot.connectionGeneration, selectionRevision: 2 });
    await expect(readMany({ auth, includeGoogleCalendar: true, historyDays: [90, 30] })).rejects.toThrow("context_changed");
  });

  it("rejects 501 Calendar events instead of disclosing partial context", async () => {
    const fixture = await calendarFixture();
    fixture.events = Array.from({ length: 501 }, (_, index) => ({ ...fixture.events[0], id: `google_calendar/calendar-1/event-${index}`,
      providerEventId: `event-${index}`, logicalInstanceId: `instance-${index}` }));
    fixture.coverage[0].itemCount = 501;
    calendar.getCalendarEventsForAdvisor.mockResolvedValueOnce({ result: { ok: true, snapshot: fixture }, connection: { selectionRevision: 2 } });
    await expect(readOne({ auth: calendarFence(fixture.connectionGeneration), includeGoogleCalendar: true }))
      .rejects.toMatchObject({ code: "context_limit_exceeded", retryable: false });
    expect(admission.releaseAdvisorDayContextRead).toHaveBeenCalledOnce();
  });
});

describe("historical completion times", () => {
  const marked = (dates: string[], minutes: string[]) => dates.map((localDate, index) => ({
    id: `history-${index}`, behaviorId: "behavior-1", localDate, status: "completed", statusMarkedAt: `${localDate}T12:${minutes[index]}:00Z`,
  }));
  const clock = () => NOW;

  it("summarizes completion marks from one snapshot for each selected window and gates acquisition", async () => {
    const historyOccurrences = marked(["2026-09-18", "2026-09-17", "2026-09-16"], ["10", "25", "15"]);
    withSnapshot({ historyOccurrences });
    const results = await readMany({ now: undefined, clock, historyDays: [7, 2], includeHistoricalCompletionTimes: true });
    expect(repo.readAdvisorCadenceSnapshot).toHaveBeenCalledTimes(1);
    expect(results[0].cadence.historicalCompletionTimes?.behaviors[0]).toMatchObject({ sampleCount: 3, typicalMarkedTime: "08:15" });
    expect(results[1].cadence.historicalCompletionTimes?.behaviors[0]).toMatchObject({ sampleCount: 2, typicalMarkedTime: null, exclusions: { outsideWindow: 1 } });
    expect((await readOne({ now: undefined, clock })).cadence).not.toHaveProperty("historicalCompletionTimes");
    withSnapshot({ historyOccurrences: historyOccurrences.map(({ id, behaviorId, localDate, status }) => ({ id, behaviorId, localDate, status })) });
    expect((await readOne({ now: undefined, clock, includeHistoricalCompletionTimes: true })).cadence.historicalCompletionTimes?.behaviors[0].reason).toBe("source_unavailable");
  });

  it("excludes connector completions from marking patterns (Ticket 322)", async () => {
    withSnapshot({ historyOccurrences: marked(["2026-09-18", "2026-09-17", "2026-09-16", "2026-09-15"], ["10", "25", "15", "20"]) });
    const read = async () => (await readOne({ now: undefined, clock, includeHistoricalCompletionTimes: true })).cadence.historicalCompletionTimes?.behaviors[0];
    sourceMatches.listConnectorMarkedOccurrenceIds.mockResolvedValueOnce(new Set(["history-3"]));
    expect(await read()).toMatchObject({ sampleCount: 3, exclusions: { missingMark: 1 } });
    // A failed read of connector marks never counts them as the user's own.
    sourceMatches.listConnectorMarkedOccurrenceIds.mockRejectedValueOnce(new Error("connector_marks_unavailable"));
    expect((await read())?.reason).toBe("source_unavailable");
  });
});

describe("separately disclosed connector sources (Ticket 239)", () => {
  const sourcesAuthorization: AdvisorAuthorizationFence = {
    ...authorization,
    outlookCalendar: { calendarIds: ["calendar-1"], connectionGeneration: 2, selectionRevision: 3 },
    icloudCalendar: null,
    hevy: { connectionGeneration: 1 },
  };
  const icloud = { ...sourcesAuthorization, icloudCalendar: { calendarIds: ["calendar-1"], connectionGeneration: 4, selectionRevision: 2 } };
  const request = (overrides: Partial<{ outlookCalendar: boolean; icloudCalendar: boolean; hevy: boolean; deadlineAt: number }> = {}) => ({
    outlookCalendar: true, icloudCalendar: false, hevy: true, deadlineAt: Date.now() + 50_000, ...overrides,
  });
  const icloudOnly = (overrides = {}) => request({ outlookCalendar: false, hevy: false, icloudCalendar: true, ...overrides });
  const read = (extra: Partial<ReadInput> & { auth?: AdvisorAuthorizationFence } = {}) =>
    readOne({ auth: sourcesAuthorization, connectorSources: request(), ...extra });
  const connected = (generation: number, selectionRevision: number, selectedSourceIds: string[] = ["calendar-1"]) =>
    ({ status: "connected", generation, selectionRevision, preferences: { selectedSourceIds } });
  /** Moves a fixture snapshot onto 2026-09-19 with one event at 15:00. */
  const onDay = (snapshot: FixtureSnapshot) => Object.assign(snapshot, {
    requestedRange: { ...snapshot.requestedRange, startLocalDate: "2026-09-19", endLocalDate: "2026-09-19" },
    fetchedAt: "2026-09-19T12:00:01Z",
    freshness: { ...snapshot.freshness, refreshedAt: "2026-09-19T12:00:01Z" },
    coverage: [{ ...snapshot.coverage[0], startLocalDate: "2026-09-19", endLocalDate: "2026-09-19" }],
    events: [{ ...snapshot.events[0], startAt: "2026-09-19T15:00:00Z", endAt: "2026-09-19T15:30:00Z" }],
  });
  let hevySnapshot: FixtureSnapshot;

  beforeEach(async () => {
    const { outlookDaySnapshot, hevyDaySnapshot } = await import("./helpers/connector-day-context");
    const outlookSnapshot = onDay(outlookDaySnapshot());
    hevySnapshot = hevyDaySnapshot();
    Object.assign(hevySnapshot, {
      requestedRange: { ...hevySnapshot.requestedRange, startLocalDate: "2026-09-19", endLocalDate: "2026-09-19" },
      fetchedAt: "2026-09-19T12:00:01Z",
      activities: [{ ...hevySnapshot.activities[0], startAt: "2026-09-19T10:00:00Z", endAt: "2026-09-19T10:45:00Z", localStartDate: "2026-09-19" }],
    });
    connectors.getOutlookCalendarEventsForCaller.mockResolvedValue({ connection: { selectionRevision: 3 }, result: { ok: true, snapshot: outlookSnapshot } });
    connectors.getHevyActivities.mockResolvedValue(hevySnapshot);
    connectors.getOutlookCalendarConnection.mockResolvedValue(connected(2, 3));
    connectors.getConnectorConnection.mockResolvedValue(connected(1, 0, []));
  });

  it("reads nothing new and keeps exact 1.0 output without a disclosed source request", async () => {
    const plain = await read({ connectorSources: undefined, auth: authorization });
    const declined = await read({ connectorSources: request({ outlookCalendar: false, hevy: false }) });
    for (const context of [plain, declined]) {
      expect(context.version).toBe("1.0");
      expect(context.connectors).toEqual([{ source: "google_calendar", state: "not_requested" }]);
    }
    expect(connectors.getOutlookCalendarEventsForCaller).not.toHaveBeenCalled();
    expect(connectors.getHevyActivities).not.toHaveBeenCalled();
  });

  it("denies a requested source without its disclosure fence before admission or any read", async () => {
    await expect(read({ auth: authorization })).rejects.toMatchObject({ code: "access_denied" });
    await expect(read({ connectorSources: icloudOnly() })).rejects.toMatchObject({ code: "access_denied" });
    expect(admission.acquireAdvisorDayContextRead).not.toHaveBeenCalled();
    expect(connectors.getOutlookCalendarEventsForCaller).not.toHaveBeenCalled();
  });

  it("reads each disclosed source within its fence and the bounded budget, keeping workouts as past timing only", async () => {
    const context = await read();
    expect(context.version).toBe("1.1");
    expect(context.status).toBe("complete");
    expect(context.connectors.map((item) => item.source)).toEqual(["google_calendar", "outlook_calendar", "hevy"]);
    const outlookOptions = connectors.getOutlookCalendarEventsForCaller.mock.calls[0]![3];
    expect(connectors.getOutlookCalendarEventsForCaller).toHaveBeenCalledWith({ client, user }, "2026-09-19", "2026-09-19", expect.objectContaining({
      authorizedCalendarIds: ["calendar-1"], expectedConnectionGeneration: 2, expectedSelectionRevision: 3, signal: expect.any(AbortSignal),
    }));
    expect(outlookOptions.deadlineMs).toBeGreaterThan(24_000);
    expect(outlookOptions.deadlineMs).toBeLessThanOrEqual(25_000);
    const hevyOptions = connectors.getHevyActivities.mock.calls[0]![3];
    expect(connectors.getHevyActivities).toHaveBeenCalledWith({ client, user }, "2026-09-19", "2026-09-19", expect.objectContaining({
      expectedConnectionGeneration: 1, signal: expect.any(AbortSignal),
    }));
    expect(hevyOptions.deadlineMs).toBeLessThanOrEqual(25_000);
    const activity = context.connectors.find((item) => item.source === "hevy");
    expect(activity).toMatchObject({ state: "current", activities: [{ startAt: "2026-09-19T10:00:00Z", endAt: "2026-09-19T10:45:00Z", location: "unsupported" }] });
    expect(JSON.stringify(context)).not.toMatch(/Private review|hevy\/[0-9a-f]{16}|calendar-1/);
  });

  it("caps each read by the remaining source budget and skips reads once it is spent", async () => {
    await read({ connectorSources: request({ deadlineAt: Date.now() + 8_000 }) });
    expect(connectors.getOutlookCalendarEventsForCaller.mock.calls[0]![3].deadlineMs).toBeLessThanOrEqual(8_000);
    expect(connectors.getHevyActivities.mock.calls[0]![3].deadlineMs).toBeLessThanOrEqual(8_000);
    vi.clearAllMocks();
    leaseAllowed();
    const spent = await read({ connectorSources: request({ deadlineAt: Date.now() - 1 }) });
    expect(connectors.getOutlookCalendarEventsForCaller).not.toHaveBeenCalled();
    expect(connectors.getHevyActivities).not.toHaveBeenCalled();
    expect(spent.status).toBe("partial");
    expect(spent.connectors.slice(1)).toEqual([
      expect.objectContaining({ source: "outlook_calendar", state: "unavailable", failure: expect.objectContaining({ code: "timeout" }), events: [] }),
      expect.objectContaining({ source: "hevy", state: "unavailable", failure: expect.objectContaining({ code: "timeout" }), activities: [] }),
    ]);
  });

  it("reports provider failures and partial reads as unknown, never as an empty day", async () => {
    const { ConnectorError } = await import("../lib/types/connectors");
    connectors.getOutlookCalendarEventsForCaller.mockRejectedValue(new ConnectorError("rate_limited"));
    hevySnapshot.completeness = "incomplete";
    hevySnapshot.coverage = { ...hevySnapshot.coverage, paginationComplete: false };
    hevySnapshot.failures = [{ code: "incomplete_pagination", message: "Hevy pages changed during the read.", retryable: true, retryAfterSeconds: null }];
    const context = await read();
    expect(context.status).toBe("partial");
    expect(context.connectors.slice(1)).toEqual([
      expect.objectContaining({ source: "outlook_calendar", state: "unavailable", complete: false, failure: { code: "rate_limited", retryable: true, retryAfterSeconds: null } }),
      expect.objectContaining({ source: "hevy", state: "incomplete", complete: false, activities: [] }),
    ]);
  });

  it("reads a disclosed iCloud source through its service within the fence and budget, sending no titles or provider IDs (Ticket 240)", async () => {
    const { icloudDaySnapshot } = await import("./helpers/connector-day-context");
    connectors.getIcloudCalendarEventsForCaller.mockResolvedValue({ connection: { selectionRevision: 2 }, result: { ok: true, snapshot: onDay(icloudDaySnapshot()) } });
    connectors.getIcloudCalendarConnection.mockResolvedValue(connected(4, 2));
    const context = await read({ auth: icloud, connectorSources: icloudOnly({ deadlineAt: Date.now() + 9_000 }) });
    expect(context.version).toBe("1.1");
    expect(context.connectors[1]).toMatchObject({ source: "icloud_calendar", state: "current", complete: true, events: [expect.objectContaining({ interval: expect.objectContaining({ startAt: "2026-09-19T15:00:00Z" }) })] });
    const options = connectors.getIcloudCalendarEventsForCaller.mock.calls[0]![3];
    expect(connectors.getIcloudCalendarEventsForCaller).toHaveBeenCalledWith({ client, user }, "2026-09-19", "2026-09-19", expect.objectContaining({
      authorizedCalendarIds: ["calendar-1"], expectedConnectionGeneration: 4, expectedSelectionRevision: 2, signal: expect.any(AbortSignal) }));
    expect(options.deadlineMs).toBeLessThanOrEqual(9_000);
    expect(connectors.getOutlookCalendarEventsForCaller).not.toHaveBeenCalled();
    expect(JSON.stringify(context)).not.toMatch(/Private dentist|uid-9|calendar-1/);
  });

  it("reports an iCloud read failure or spent budget as unavailable, never an empty day, and fences an iCloud change", async () => {
    const { ConnectorError } = await import("../lib/types/connectors");
    connectors.getIcloudCalendarConnection.mockResolvedValue(connected(4, 2));
    connectors.getIcloudCalendarEventsForCaller.mockRejectedValue(new ConnectorError("incomplete_pagination"));
    const failed = await read({ auth: icloud, connectorSources: icloudOnly() });
    expect(failed.connectors[1]).toMatchObject({ source: "icloud_calendar", state: "unavailable", events: [], failure: { code: "incomplete_pagination" } });
    connectors.getIcloudCalendarEventsForCaller.mockClear();
    const spent = await read({ auth: icloud, connectorSources: icloudOnly({ deadlineAt: Date.now() - 1 }) });
    expect(connectors.getIcloudCalendarEventsForCaller).not.toHaveBeenCalled();
    expect(spent.connectors[1]).toMatchObject({ state: "unavailable", failure: { code: "timeout" } });
    connectors.getIcloudCalendarConnection.mockResolvedValueOnce(connected(5, 2));
    await expect(read({ auth: icloud, connectorSources: icloudOnly() })).rejects.toMatchObject({ code: "context_changed" });
  });

  it("rejects output when a source connection or selection changes during or after its read", async () => {
    const { ConnectorError } = await import("../lib/types/connectors");
    connectors.getHevyActivities.mockRejectedValueOnce(new ConnectorError("connection_changed"));
    await expect(read()).rejects.toMatchObject({ code: "context_changed" });
    connectors.getOutlookCalendarConnection.mockResolvedValueOnce(connected(2, 4));
    await expect(read()).rejects.toMatchObject({ code: "context_changed" });
    connectors.getConnectorConnection.mockResolvedValueOnce({ ...connected(2, 0, []), status: "disconnected" });
    await expect(read()).rejects.toMatchObject({ code: "context_changed" });
    const revoked = { ...sourcesAuthorization, hevy: null };
    await expect(read({ revalidateAuthorization: async () => revoked })).rejects.toMatchObject({ code: "context_changed" });
  });

  it("cancels pending provider reads when the brief is aborted", async () => {
    let providerSignal: AbortSignal | undefined;
    connectors.getOutlookCalendarEventsForCaller.mockImplementation((_caller, _start, _end, options) => {
      providerSignal = options.signal;
      return new Promise(() => {});
    });
    const controller = new AbortController();
    const pending = read({ signal: controller.signal });
    await vi.waitFor(() => expect(providerSignal).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "timeout" });
    expect(providerSignal?.aborted).toBe(true);
  });
});

// Advisor Phase 3A1: the advisor's day context sees a moved item where it sits, who
// moved it, and today's answered brief lines and notices, all by opaque ref.
describe("advisor day context with moves", () => {
  const ref = (kind: string, value: string) => `${kind}_${value}`;
  const duration = { kind: "unknown", reason: "no_history", sampleCount: 0, requiredSampleCount: 3, lookbackDays: 90 } as const;
  const walk = { behaviorId: "b1", title: "Walk", status: "unresolved", localDate: "2026-11-18", scheduleKind: "exact", scheduleEndTime: null, duration: duration as never };
  const project = (extra: Partial<Parameters<typeof projectAdvisorCadenceSource>[0]> = {}) => projectAdvisorCadenceSource({
    observedAt: "2026-11-18T15:00:00Z", revision: "r1", historyStartLocalDate: "2026-08-20", historyEndLocalDateExclusive: "2026-11-18",
    historyDays: 90, behaviors: [{ id: "b1" }], historyOccurrences: [], historyComplete: true, makeOpaqueRef: ref as never,
    occurrences: [
      { ...walk, id: "o1", startAt: "2026-11-18T21:00:00Z", scheduleStartTime: "14:00:00",
        move: { plannedFor: "2026-11-18T19:00:00Z", endAt: "2026-11-18T21:30:00Z", by: "daily_brief" } },
      { ...walk, id: "o2", startAt: "2026-11-18T23:00:00Z", scheduleStartTime: "18:00:00" },
    ] as never,
    ...extra,
  });

  it("puts a moved item at its moved time and keeps the plan beside it", () => {
    const cadence = project();
    expect(cadence.occurrences[0]).toMatchObject({ ref: "occurrence_o1", scheduledFor: "2026-11-18T21:00:00Z",
      move: { plannedFor: "2026-11-18T19:00:00Z", endAt: "2026-11-18T21:30:00Z", by: "daily_brief" } });
    expect(cadence.occurrences[1]).not.toHaveProperty("move");
    expect(cadence).not.toHaveProperty("moveDay");
  });

  it("names today's answers and notices by ref, and drops any for items outside the day", () => {
    const cadence = project({ moveDay: {
      answers: [{ occurrenceId: "o1", kind: "yes" }, { occurrenceId: "elsewhere", kind: "no" }],
      conflicts: [{ occurrenceId: "o1", conflictingOccurrenceId: "o2" }, { occurrenceId: "o2", conflictingOccurrenceId: "elsewhere" }],
    } });
    expect(cadence.moveDay).toEqual({
      answers: [{ occurrenceRef: "occurrence_o1", kind: "yes" }],
      conflicts: [{ occurrenceRef: "occurrence_o1", conflictingOccurrenceRef: "occurrence_o2" }, { occurrenceRef: "occurrence_o2", conflictingOccurrenceRef: null }],
    });
  });
});

describe("advisor day-context route", () => {
  const routeRequest = (headers?: HeadersInit) => new Request("https://cadence.example/api/advisor/day-context?date=2026-09-19", { headers });
  const expectRefusal = async (response: Response, status: number, code: string) => {
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ version: "1.0", error: { code, retryable: false, retryAfterSeconds: null } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  };

  it.each([
    ["does not disclose context without a credential", undefined, 401, "unauthenticated"],
    ["rejects every bearer credential while issuance is unavailable", { authorization: "Bearer copied-owner-session" }, 403, "access_denied"],
  ] as const)("%s", async (_name, headers, status, code) => {
    await expectRefusal(GET(routeRequest(headers)), status, code);
    expect(createClient).not.toHaveBeenCalled();
    expect(calendar.getCalendarEvents).not.toHaveBeenCalled();
  });

  it("rejects every non-GET method before any day-context service can run", async () => {
    for (const handler of [POST, PUT, PATCH, DELETE]) {
      const response = handler();
      expect(response.headers.get("allow")).toBe("GET");
      await expectRefusal(response, 405, "write_not_supported");
    }
  });
});
