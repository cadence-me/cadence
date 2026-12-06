import { describe, expect, it } from "vitest";
import type { PeriodDataStore } from "@cadence/core/data-store";
import { PERIOD_MESSAGES, type PeriodRecord, periodNaturalKey } from "@cadence/core/resolvers/period.resolver";
import { PERIOD_CONFLICT_MESSAGE, PERIOD_LIMIT_MESSAGE, createPeriod, deletePeriod, endPeriod, listPeriods, savePeriodNote, updatePeriod } from "@cadence/core/services/period.service";
import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { createPeriodIfAbsent, createPeriodStore } from "@/lib/db/periods.repo";
import { applyBehaviorLogPeriods, previewBehaviorLogPeriods } from "@cadence/core/services/behaviorlog-period.service";
import { exportBundle, memoryPeriodStore, period, periodReview, reviewFiles, reviews } from "./helpers/period-portability-fixture";

// Behaves like the hosted functions: compare-and-set on revision, an unchanged
// write keeps the revision, and the 500 cap refuses a create.
function fakeStore(seed: PeriodRecord[] = [], cap = 500) {
  const rows = new Map(seed.map((row) => [row.id, { ...row }]));
  const calls: string[] = [];
  let created = 0;
  const store: PeriodDataStore = {
    async listPeriods(range) {
      calls.push(range ? `list:${range.from}:${range.to}` : "list");
      return [...rows.values()].map((row) => ({ ...row })).reverse();
    },
    async getPeriod(id) {
      calls.push("get");
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async createPeriod(input) {
      calls.push("create");
      if (rows.size >= cap) throw new Error(PERIOD_LIMIT_MESSAGE);
      created += 1;
      const row: PeriodRecord = {
        id: `created-${created}`, user_id: "user-1", label: input.label, start_on: input.startOn, end_on: input.endOn,
        note: input.note, revision: 1, created_at: "2026-11-25T10:00:00Z", updated_at: "2026-11-25T10:00:00Z",
      };
      rows.set(row.id, row);
      return { ...row };
    },
    async updatePeriod(input) {
      calls.push("update");
      const row = rows.get(input.id);
      if (!row || row.revision !== input.expectedRevision) return null;
      const next = {
        ...row, label: input.label, start_on: input.startOn, end_on: input.endOn, note: input.note,
        revision: row.revision + 1, updated_at: "2026-11-25T11:00:00Z",
      };
      rows.set(row.id, next);
      return { ...next };
    },
    async deletePeriod(input) {
      calls.push("delete");
      const row = rows.get(input.id);
      if (!row || row.revision !== input.expectedRevision) return null;
      rows.delete(row.id);
      return row.id;
    },
  };
  return { store, rows, calls };
}

function record(overrides: Partial<PeriodRecord> = {}): PeriodRecord {
  return {
    id: "period-1", user_id: "user-1", label: "Sick", start_on: "2026-11-03", end_on: null, note: null,
    revision: 1, created_at: "2026-11-03T12:00:00Z", updated_at: "2026-11-03T12:00:00Z", ...overrides,
  };
}

describe("createPeriod", () => {
  it("stores the normalized fields", async () => {
    const { store, rows } = fakeStore();
    const result = await createPeriod(store, { label: "  Sick ", startOn: "2026-11-03", endOn: "", note: " Flu\r\nRest " });
    expect(result.changed).toBe(true);
    expect(result.period).toMatchObject({ label: "Sick", start_on: "2026-11-03", end_on: null, note: "Flu\nRest", revision: 1 });
    expect(rows.size).toBe(1);
  });

  it("does not reach the store with invalid input", async () => {
    const { store, calls } = fakeStore();
    await expect(createPeriod(store, { label: " ", startOn: "2026-11-03" })).rejects.toThrow(PERIOD_MESSAGES.labelRequired);
    await expect(createPeriod(store, { label: "Sick", startOn: "2026-11-03", endOn: "2026-11-01" }))
      .rejects.toThrow(PERIOD_MESSAGES.endBeforeStart);
    expect(calls).toEqual([]);
  });

  it("passes on the store's refusal at the cap", async () => {
    const { store } = fakeStore([record()], 1);
    await expect(createPeriod(store, { label: "Travel", startOn: "2026-11-05" })).rejects.toThrow(PERIOD_LIMIT_MESSAGE);
    expect(PERIOD_LIMIT_MESSAGE).toContain("500");
  });
});

describe("updatePeriod", () => {
  it("changes only the fields that were sent and raises the revision", async () => {
    const { store } = fakeStore([record({ note: "Flu" })]);
    const result = await updatePeriod(store, { id: "period-1", expectedRevision: 1, endOn: "2026-11-09" });
    expect(result).toMatchObject({ changed: true, period: { label: "Sick", end_on: "2026-11-09", note: "Flu", revision: 2 } });
  });

  it("accepts the revision as digits from a form field", async () => {
    const { store } = fakeStore([record()]);
    expect((await updatePeriod(store, { id: "period-1", expectedRevision: "1", label: "Flu" })).period.label).toBe("Flu");
  });

  it("returns the stored Period without a write when nothing changes", async () => {
    const { store, calls } = fakeStore([record({ end_on: "2026-11-09", note: "Flu" })]);
    const result = await updatePeriod(store, {
      id: "period-1", expectedRevision: 1, label: " Sick ", startOn: "2026-11-03", endOn: "2026-11-09", note: "Flu",
    });
    expect(result).toMatchObject({ changed: false, period: { revision: 1 } });
    expect(calls).toEqual(["get"]);
  });

  it("turns a stale revision or a missing Period into the conflict message", async () => {
    const { store, calls } = fakeStore([record({ revision: 3 })]);
    await expect(updatePeriod(store, { id: "period-1", expectedRevision: 2, label: "Flu" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    await expect(updatePeriod(store, { id: "gone", expectedRevision: 1, label: "Flu" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    expect(calls).toEqual(["get", "get"]);
  });

  it("turns a null store result into the conflict message", async () => {
    const { store } = fakeStore([record()]);
    const racing: PeriodDataStore = { ...store, updatePeriod: async () => null };
    await expect(updatePeriod(racing, { id: "period-1", expectedRevision: 1, label: "Flu" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
  });

  it("validates before reading or writing", async () => {
    const { store, calls } = fakeStore([record({ end_on: "2026-11-09" })]);
    await expect(updatePeriod(store, { id: "period-1", expectedRevision: null, label: "Flu" })).rejects.toThrow(PERIOD_MESSAGES.revisionInvalid);
    await expect(updatePeriod(store, { id: null, expectedRevision: 1, label: "Flu" })).rejects.toThrow(PERIOD_MESSAGES.revisionInvalid);
    expect(calls).toEqual([]);
    await expect(updatePeriod(store, { id: "period-1", expectedRevision: 1, startOn: "2026-11-10" }))
      .rejects.toThrow(PERIOD_MESSAGES.endBeforeStart);
    expect(calls).toEqual(["get"]);
  });
});

describe("savePeriodNote", () => {
  it("saves only the note against the note the field last read", async () => {
    const { store, calls } = fakeStore([record({ note: "Flu", revision: 4, end_on: "2026-11-09" })]);
    const result = await savePeriodNote(store, { id: "period-1", expectedNote: "Flu\r\n", note: " Flu\r\nRest " });
    expect(result).toMatchObject({ changed: true, period: { label: "Sick", end_on: "2026-11-09", note: "Flu\nRest", revision: 5 } });
    expect(calls).toEqual(["get", "update"]);
  });

  it("adds a first note and clears one, with an empty expected note meaning none", async () => {
    const { store } = fakeStore([record()]);
    expect((await savePeriodNote(store, { id: "period-1", expectedNote: "", note: "Rest" })).period.note).toBe("Rest");
    expect((await savePeriodNote(store, { id: "period-1", expectedNote: "Rest", note: "  " })).period.note).toBeNull();
  });

  it("writes nothing when the stored note is already the one being saved", async () => {
    const { store, calls } = fakeStore([record({ note: "Rest" })]);
    const repeat = await savePeriodNote(store, { id: "period-1", expectedNote: "Older", note: "Rest" });
    expect(repeat).toMatchObject({ changed: false, period: { revision: 1 } });
    expect(calls).toEqual(["get"]);
  });

  it("reports a conflict when the note changed elsewhere, the Period is gone or the write lost a race", async () => {
    const { store } = fakeStore([record({ note: "Changed elsewhere" })]);
    await expect(savePeriodNote(store, { id: "period-1", expectedNote: "Flu", note: "Flu and rest" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    await expect(savePeriodNote(store, { id: "missing", expectedNote: "", note: "Rest" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    await expect(savePeriodNote({ ...store, updatePeriod: async () => null }, { id: "period-1", expectedNote: "Changed elsewhere", note: "Rest" }))
      .rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
  });

  it("applies the note rules before reading", async () => {
    const { store, calls } = fakeStore([record()]);
    await expect(savePeriodNote(store, { id: "period-1", expectedNote: "", note: "x".repeat(2001) })).rejects.toThrow(PERIOD_MESSAGES.noteTooLong);
    expect(calls).toEqual([]);
  });
});

describe("endPeriod", () => {
  it("sets the last day to the injected today", async () => {
    const { store } = fakeStore([record({ note: "Flu" })]);
    const result = await endPeriod(store, { id: "period-1", expectedRevision: 1, today: "2026-11-10" });
    expect(result).toMatchObject({ changed: true, period: { end_on: "2026-11-10", note: "Flu", label: "Sick", revision: 2 } });
  });

  it("refuses a Period that has not started or has already ended, without a write", async () => {
    const { store, calls } = fakeStore([
      record({ id: "future", start_on: "2026-11-11" }),
      record({ id: "ended", end_on: "2026-11-09" }),
      record({ id: "ends-today", end_on: "2026-11-10" }),
    ]);
    await expect(endPeriod(store, { id: "future", expectedRevision: 1, today: "2026-11-10" })).rejects.toThrow(PERIOD_MESSAGES.endNotStarted);
    await expect(endPeriod(store, { id: "ended", expectedRevision: 1, today: "2026-11-10" })).rejects.toThrow(PERIOD_MESSAGES.endAlreadyEnded);
    await expect(endPeriod(store, { id: "ends-today", expectedRevision: 1, today: "2026-11-10" })).rejects.toThrow(PERIOD_MESSAGES.endAlreadyEnded);
    expect(calls).not.toContain("update");
  });

  it("reports a conflict for a stale revision, a missing Period or a lost race", async () => {
    const { store } = fakeStore([record({ revision: 2 })]);
    await expect(endPeriod(store, { id: "period-1", expectedRevision: 1, today: "2026-11-10" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    await expect(endPeriod(store, { id: "gone", expectedRevision: 1, today: "2026-11-10" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    const racing: PeriodDataStore = { ...store, updatePeriod: async () => null };
    await expect(endPeriod(racing, { id: "period-1", expectedRevision: 2, today: "2026-11-10" })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
  });

  it("needs a valid today", async () => {
    const { store, calls } = fakeStore([record()]);
    await expect(endPeriod(store, { id: "period-1", expectedRevision: 1, today: "today" })).rejects.toThrow(PERIOD_MESSAGES.dateInvalid);
    expect(calls).toEqual([]);
  });
});

describe("deletePeriod", () => {
  it("removes the Period and returns its id", async () => {
    const { store, rows } = fakeStore([record()]);
    await expect(deletePeriod(store, { id: "period-1", expectedRevision: "1" })).resolves.toEqual({ id: "period-1" });
    expect(rows.size).toBe(0);
  });

  it("turns a stale revision or a missing Period into the conflict message", async () => {
    const { store, rows } = fakeStore([record({ revision: 2 })]);
    await expect(deletePeriod(store, { id: "period-1", expectedRevision: 1 })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    await expect(deletePeriod(store, { id: "gone", expectedRevision: 1 })).rejects.toThrow(PERIOD_CONFLICT_MESSAGE);
    expect(rows.size).toBe(1);
    await expect(deletePeriod(store, { id: "period-1", expectedRevision: undefined })).rejects.toThrow(PERIOD_MESSAGES.revisionInvalid);
  });
});

describe("listPeriods", () => {
  const seed = [
    record({ id: "a", start_on: "2026-10-01", end_on: "2026-10-05" }),
    record({ id: "b", start_on: "2026-11-03", end_on: null }),
    record({ id: "c", start_on: "2026-11-03", end_on: "2026-11-04" }),
    record({ id: "d", start_on: "2026-12-01", end_on: null }),
  ];

  it("returns every Period in display order when no range is given", async () => {
    const { store, calls } = fakeStore(seed);
    expect((await listPeriods(store)).map((row) => row.id)).toEqual(["a", "c", "b", "d"]);
    expect(calls).toEqual(["list"]);
  });

  it("filters to the range even when the store returns more", async () => {
    const { store, calls } = fakeStore(seed);
    expect((await listPeriods(store, { from: "2026-11-01", to: "2026-11-30" })).map((row) => row.id)).toEqual(["c", "b"]);
    expect(calls).toEqual(["list:2026-11-01:2026-11-30"]);
  });

  it("limits a range to 366 days unless the caller lifts the limit", async () => {
    const { store, calls } = fakeStore(seed);
    await expect(listPeriods(store, { from: "2025-01-01", to: "2026-12-31" })).rejects.toThrow(PERIOD_MESSAGES.rangeTooLong);
    expect(calls).toEqual([]);
    expect(await listPeriods(store, { from: "2025-01-01", to: "2026-12-31" }, { maxDays: null })).toHaveLength(4);
  });
});

/** Ticket 373: the web adapter for `public.create_period_if_absent`. */

const ROW = {
  id: "50000000-0000-4000-8000-000000000001", user_id: "user-1", label: "Sick", start_on: "2026-11-03", end_on: null,
  note: null, revision: 1, created_at: "2026-11-03T12:00:00Z", updated_at: "2026-11-03T12:00:00Z",
};

function client(result: { data: unknown; error: { code: string; message: string } | null }) {
  const calls: Array<{ fn: string; args: unknown }> = [];
  const supabase = {
    rpc: (fn: string, args: unknown) => {
      calls.push({ fn, args });
      return { maybeSingle: async () => result };
    },
  } as unknown as AppSupabaseClient;
  return { supabase, calls };
}

const INPUT = { label: "Sick", startOn: "2026-11-03", endOn: null, note: "Flu" };

describe("createPeriodIfAbsent on web", () => {
  it("calls the function and separates the Period from the created flag", async () => {
    const { supabase, calls } = client({ data: { ...ROW, created: true }, error: null });
    expect(await createPeriodIfAbsent(supabase, INPUT)).toEqual({ period: ROW, created: true });
    expect(calls).toEqual([{ fn: "create_period_if_absent", args: { p_label: "Sick", p_start_on: "2026-11-03", p_end_on: null, p_note: "Flu" } }]);
  });

  it("reports an existing Period as not created, through the store", async () => {
    const { supabase } = client({ data: { ...ROW, note: "Stored", created: false }, error: null });
    expect(await createPeriodStore(supabase, "user-1").createPeriodIfAbsent!(INPUT)).toEqual({ period: { ...ROW, note: "Stored" }, created: false });
  });

  it("turns the cap error into the limit message and passes other errors on", async () => {
    await expect(createPeriodIfAbsent(client({ data: null, error: { code: "54000", message: "cap" } }).supabase, INPUT)).rejects.toThrow(PERIOD_LIMIT_MESSAGE);
    await expect(createPeriodIfAbsent(client({ data: null, error: { code: "22023", message: "bad" } }).supabase, INPUT)).rejects.toMatchObject({ code: "22023" });
  });

  it("refuses an answer without a row or without the created flag", async () => {
    await expect(createPeriodIfAbsent(client({ data: null, error: null }).supabase, INPUT)).rejects.toThrow("The period was not saved.");
    await expect(createPeriodIfAbsent(client({ data: ROW, error: null }).supabase, INPUT)).rejects.toThrow("The period was not saved.");
  });
});

/** Ticket 373: saving Periods from a BehaviorLog bundle after the main import or restore commits. */

const SOURCE = [
  period({ id: "70000000-0000-4000-8000-000000000001", label: "Sick", start_on: "2026-06-01", end_on: "2026-06-03", note: "Flu" }),
  period({ id: "70000000-0000-4000-8000-000000000002", label: "Travel", start_on: "2026-06-02", end_on: "2026-06-06" }),
  period({ id: "70000000-0000-4000-8000-000000000003", label: "Night shifts", start_on: "2026-05-01", end_on: null }),
  period({ id: "70000000-0000-4000-8000-000000000004", label: "Leave", start_on: "2026-07-01", end_on: null, note: "Booked" }),
];
const fields = (row: { label: string; start_on: string; end_on: string | null; note: string | null }) =>
  [row.label, row.start_on, row.end_on, row.note];

describe("BehaviorLog Period import and restore", () => {
  it("returns null for a bundle with no Periods and reads nothing", async () => {
    const files = exportBundle(undefined).behaviorLog.files;
    const store = { listPeriods: async () => { throw new Error("not read"); } };
    expect(await previewBehaviorLogPeriods(store, files, "import")).toBeNull();
    expect(await applyBehaviorLogPeriods(memoryPeriodStore().store, files, "restore")).toBeNull();
  });

  it("round-trips an export into an empty account, ongoing and future Periods included", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    const { store, rows } = memoryPeriodStore();
    expect(await previewBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 4, existing: 0, overLimit: 0 });
    expect(rows).toHaveLength(0);
    expect(await applyBehaviorLogPeriods(store, files, "import")).toEqual({
      mode: "import", unavailable: false, added: 4, notesSet: 0, existing: 0, overLimit: 0, failed: 0, skippedCount: 0,
    });
    expect(rows.map(fields).sort()).toEqual(SOURCE.map(fields).sort());
    // New ids: the file's ids are never stored.
    expect(rows.some((row) => SOURCE.some((source) => source.id === row.id))).toBe(false);
    // Exporting the new account writes the same Period reviews apart from ids and timestamps.
    const strip = (list: ReturnType<typeof reviews>) => list.map((review) => [review.period_start_local_date, review.period_end_local_date, review.summary_markdown]);
    expect(strip(reviews(exportBundle(rows).behaviorLog.files))).toEqual(strip(reviews(files)));
  });

  it("adds nothing on a repeated import", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    const { store, rows, calls } = memoryPeriodStore();
    await applyBehaviorLogPeriods(store, files, "import");
    expect(await previewBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 0, existing: 4 });
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 0, existing: 4, failed: 0 });
    expect(rows).toHaveLength(4);
    expect(calls).toEqual({ create: 4, update: 0, createIfAbsent: 0 });
  });

  it("stores each Period once when two applies of the same bundle overlap", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    for (const [first, second] of [["import", "import"], ["restore", "restore"], ["import", "restore"]] as const) {
      const { store, rows, calls } = memoryPeriodStore([], { ifAbsent: true });
      // Both read the empty account before either saves, so both plan four creates.
      const outcomes = await Promise.all([
        applyBehaviorLogPeriods(store, files, first),
        applyBehaviorLogPeriods(store, files, second, { setNotes: false }),
      ]);
      expect(calls).toEqual({ create: 0, update: 0, createIfAbsent: 8 });
      expect(rows).toHaveLength(4);
      expect(new Set(rows.map(periodNaturalKey)).size).toBe(4);
      // Each Period is added by one apply and reported as already saved by the other.
      expect(outcomes[0]!.added + outcomes[1]!.added).toBe(4);
      expect(outcomes[0]!.existing + outcomes[1]!.existing).toBe(4);
      expect(outcomes.map((outcome) => outcome!.failed + outcome!.overLimit)).toEqual([0, 0]);
    }
  });

  it("keeps the note of the Period that was saved first when overlapping applies disagree", async () => {
    const { store, rows } = memoryPeriodStore([], { ifAbsent: true });
    await Promise.all([
      applyBehaviorLogPeriods(store, reviewFiles([periodReview({}, { note: "First" })]), "import"),
      applyBehaviorLogPeriods(store, reviewFiles([periodReview({}, { note: "Second" })]), "import"),
    ]);
    expect(rows.map((row) => row.note)).toEqual(["First"]);
  });

  it("without createPeriodIfAbsent, overlapping applies can store a Period twice (store fallback)", async () => {
    const files = exportBundle(SOURCE.slice(0, 1)).behaviorLog.files;
    const { store, rows } = memoryPeriodStore();
    expect(store.createPeriodIfAbsent).toBeUndefined();
    await Promise.all([applyBehaviorLogPeriods(store, files, "import"), applyBehaviorLogPeriods(store, files, "import")]);
    expect(rows).toHaveLength(2);
  });

  it("counts a cap refusal from createPeriodIfAbsent as not fitting, and does not throw", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    const { store, rows, calls } = memoryPeriodStore([], { limit: 1, ifAbsent: true });
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 1, overLimit: 3, failed: 0 });
    expect(rows).toHaveLength(1);
    expect(calls.createIfAbsent).toBe(2);
  });

  it("finishes a partly saved import on the next run", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    const { store, rows } = memoryPeriodStore();
    let fail = 2;
    const flaky = { ...store, createPeriod: async (input: Parameters<typeof store.createPeriod>[0]) => {
      if (fail-- > 0) throw new Error("network");
      return store.createPeriod(input);
    } };
    expect(await applyBehaviorLogPeriods(flaky, files, "import")).toMatchObject({ added: 2, failed: 2 });
    expect(await applyBehaviorLogPeriods(flaky, files, "import")).toMatchObject({ added: 2, existing: 2, failed: 0 });
    expect(new Set(rows.map(periodNaturalKey)).size).toBe(4);
  });

  it("adds a Period beside one whose label was edited after the export (known limitation)", async () => {
    const files = exportBundle(SOURCE.slice(0, 1)).behaviorLog.files;
    const { store, rows } = memoryPeriodStore([period({ id: SOURCE[0]!.id, label: "Flu week", note: "Flu" })]);
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 1, existing: 0 });
    // The same id in the file does not help: matching is by label and dates only.
    expect(rows.map((row) => row.label)).toEqual(["Flu week", "Sick"]);
  });

  it("treats a file from another account like its own: ids are ignored", async () => {
    const other = SOURCE.map((row, index) => ({ ...row, id: `90000000-0000-4000-8000-00000000000${index}`, user_id: "other-user" }));
    const files = exportBundle(other, { userId: "other-user" }).behaviorLog.files;
    // This account already has "Sick" under a different id, and an unrelated Period under one of the file's ids.
    const { store, rows } = memoryPeriodStore([
      period({ id: "mine", label: "Sick", start_on: "2026-06-01", end_on: "2026-06-03", note: "My words" }),
      period({ id: other[1]!.id, label: "Unrelated", start_on: "2026-01-01", end_on: "2026-01-02" }),
    ]);
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 3, existing: 1, failed: 0 });
    expect(rows.find((row) => row.id === "mine")!.note).toBe("My words");
    expect(rows.find((row) => row.id === other[1]!.id)).toMatchObject({ label: "Unrelated", start_on: "2026-01-01" });
    expect(rows).toHaveLength(5);
  });

  it("never changes or removes a stored Period on import", async () => {
    const files = exportBundle([period({ note: "From file" })]).behaviorLog.files;
    const initial = [period({ id: "match", note: "Mine" }), period({ id: "unnamed", label: "Not in the file", start_on: "2026-03-01", end_on: null })];
    const { store, rows, calls } = memoryPeriodStore(initial);
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 0, existing: 1, notesSet: 0 });
    expect(rows).toEqual(initial);
    expect(calls).toEqual({ create: 0, update: 0, createIfAbsent: 0 });
  });

  it("restore sets the note of a matching Period: absent keeps, null clears", async () => {
    const initial = [
      period({ id: "set", label: "Set", note: "Old" }),
      period({ id: "clear", label: "Clear", note: "Old" }),
      period({ id: "absent", label: "Absent", note: "Old" }),
      period({ id: "same", label: "Same", note: "Old" }),
      period({ id: "unnamed", label: "Unnamed", note: "Old" }),
    ];
    const files = reviewFiles([
      periodReview({ review_id: "1" }, { label: "Set", note: "New" }),
      periodReview({ review_id: "2" }, { label: "Clear", note: null }),
      periodReview({ review_id: "3" }, { label: "Absent" }),
      periodReview({ review_id: "4" }, { label: "Same", note: "Old" }),
      periodReview({ review_id: "5" }, { label: "Added", note: "Brand new" }),
    ]);
    const { store, rows } = memoryPeriodStore(initial);
    expect(await previewBehaviorLogPeriods(store, files, "restore")).toMatchObject({ added: 1, existing: 4, notesSet: 2 });
    expect(await applyBehaviorLogPeriods(store, files, "restore")).toEqual({
      mode: "restore", unavailable: false, added: 1, notesSet: 2, existing: 4, overLimit: 0, failed: 0, skippedCount: 0,
    });
    expect(Object.fromEntries(rows.map((row) => [row.label, row.note]))).toEqual({
      Set: "New", Clear: null, Absent: "Old", Same: "Old", Unnamed: "Old", Added: "Brand new",
    });
    // Only the note changed on a matched Period.
    expect(rows.find((row) => row.id === "set")).toMatchObject({ label: "Set", start_on: "2026-06-01", end_on: "2026-06-03", revision: 2 });
    // Applying again changes nothing.
    expect(await applyBehaviorLogPeriods(store, files, "restore")).toMatchObject({ added: 0, notesSet: 0, existing: 5 });
  });

  it("an export without notes restores without touching stored notes", async () => {
    const files = exportBundle([period({ note: "Secret" })], { includeNotes: false }).behaviorLog.files;
    const { store, rows } = memoryPeriodStore([period({ id: "mine", note: "Mine" })]);
    expect(await applyBehaviorLogPeriods(store, files, "restore")).toMatchObject({ existing: 1, notesSet: 0 });
    expect(rows[0]!.note).toBe("Mine");
  });

  it("a retried restore keeps a note edited since the first run", async () => {
    const files = reviewFiles([periodReview({}, { note: "From file" })]);
    const { store, rows } = memoryPeriodStore([period({ note: "Edited after the restore" })]);
    expect(await applyBehaviorLogPeriods(store, files, "restore", { setNotes: false })).toMatchObject({ existing: 1, notesSet: 0 });
    expect(rows[0]!.note).toBe("Edited after the restore");
  });

  it("reports a Period that changed between the plan and the save, and leaves it", async () => {
    const files = reviewFiles([periodReview({}, { note: "From file" })]);
    const { store, rows } = memoryPeriodStore([period({ note: "Mine", revision: 3 })]);
    const stale = { ...store, listPeriods: async () => [period({ note: "Mine", revision: 2 })] };
    expect(await applyBehaviorLogPeriods(stale, files, "restore")).toMatchObject({ existing: 1, notesSet: 0, failed: 1 });
    expect(rows[0]!.note).toBe("Mine");
  });

  it("never passes the cap: preview reports what does not fit and apply adds the rest", async () => {
    const stored = Array.from({ length: 498 }, (_, index) => period({ id: `stored-${index}`, label: `Stored ${index}` }));
    const files = exportBundle(SOURCE).behaviorLog.files;
    for (const mode of ["import", "restore"] as const) {
      const { store, rows, calls } = memoryPeriodStore(stored);
      expect(await previewBehaviorLogPeriods(store, files, mode)).toMatchObject({ added: 2, existing: 0, overLimit: 2 });
      expect(await applyBehaviorLogPeriods(store, files, mode)).toMatchObject({ added: 2, overLimit: 2, failed: 0 });
      expect(rows).toHaveLength(500);
      // Display order decides which fit: the two earliest first days.
      expect(rows.slice(-2).map((row) => row.label)).toEqual(["Night shifts", "Sick"]);
      expect(calls.create).toBe(2);
    }
  });

  it("does not throw when the store refuses a Period at the cap", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    // The plan sees an empty account; another writer has filled it to one below the cap.
    const { store, rows, calls } = memoryPeriodStore([], { limit: 1 });
    const outcome = await applyBehaviorLogPeriods(store, files, "import");
    expect(outcome).toMatchObject({ added: 1, overLimit: 3, failed: 0 });
    expect(rows).toHaveLength(1);
    // After the first refusal no further create is sent.
    expect(calls.create).toBe(2);
    expect(PERIOD_LIMIT_MESSAGE).toContain("500");
  });

  it("returns an unavailable outcome when the stored Periods cannot be read", async () => {
    const files = exportBundle(SOURCE).behaviorLog.files;
    const { store, calls } = memoryPeriodStore();
    const broken = { ...store, listPeriods: async () => { throw new Error("offline"); } };
    expect(await previewBehaviorLogPeriods(broken, files, "import")).toMatchObject({ unavailable: true });
    expect(await applyBehaviorLogPeriods(broken, files, "restore")).toMatchObject({ unavailable: true, added: 0 });
    expect(calls.create).toBe(0);
  });

  it("skips invalid Period records and still saves the valid ones", async () => {
    const files = reviewFiles([
      periodReview({ review_id: "bad-label" }, { label: "" }),
      periodReview({ review_id: "backwards", period_end_local_date: "2026-05-01" }),
      periodReview({ review_id: "good" }, { label: "Travel" }),
    ]);
    const { store, rows } = memoryPeriodStore();
    expect(await previewBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 1, skippedCount: 2 });
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 1, skippedCount: 2, failed: 0 });
    expect(rows.map((row) => row.label)).toEqual(["Travel"]);
  });

  it("leaves day-note reviews in the same file to the day-note step", async () => {
    const dayNote = { id: "60000000-0000-4000-8000-000000000001", local_date: "2026-06-02", note: "Slept badly", created_at: "2026-06-02T12:00:00Z", updated_at: "2026-06-02T12:00:00Z" };
    const files = exportBundle(SOURCE.slice(0, 1), { dayNotes: [dayNote] }).behaviorLog.files;
    const { store, rows } = memoryPeriodStore();
    expect(await applyBehaviorLogPeriods(store, files, "import")).toMatchObject({ added: 1, skippedCount: 0 });
    expect(rows.map((row) => row.label)).toEqual(["Sick"]);
  });
});
