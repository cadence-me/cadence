// Stand-in Cadence servers for the bench page and the tests, one per view. Each holds
// fixture days and applies writes to them with the real preconditions. Never shipped in a
// view bundle.
import type { OccurrenceStatus } from "./contract";
import { rollup, STATUS_LABEL, type FixtureDay, type FixtureNeedsDecision, type FixtureOccurrence, type FixtureParentGroup } from "./fixtures";

export type ToolAnswer = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: "text"; text: string }[]; _meta?: Record<string, unknown> };
type Handler = (args: Record<string, unknown>) => ToolAnswer;

export type MockServer = Readonly<{
  /** The result of the tool call that opens the view. */
  open(): ToolAnswer;
  reads: Readonly<Record<string, Handler>>;
  writes: Readonly<Record<string, Handler>>;
  /** The change that happens "somewhere else" before a conflicting write arrives. */
  changeElsewhere(name: string, args: Record<string, unknown>): void;
}>;

export function answer(structuredContent: object): ToolAnswer {
  const copy = structuredClone(structuredContent) as Record<string, unknown>;
  return { structuredContent: copy, content: [{ type: "text", text: JSON.stringify(copy) }] };
}

export function errorAnswer(code: string, extra: Record<string, unknown> = {}): ToolAnswer {
  return { ...answer({ error: { code, message: code, ...extra } }), isError: true };
}

type StoredDay = { occurrences: FixtureOccurrence[]; parent_groups: FixtureParentGroup[] };

/** The Occurrences of some days, and the three tools a row writes with. */
function occurrenceStore(days: readonly StoredDay[]) {
  let revision = 1;
  const all = () => days.flatMap((day) => day.occurrences);
  const find = (id: unknown) => all().find((occurrence) => occurrence.id === id);
  const touch = (occurrence: FixtureOccurrence) => { occurrence.revision = `r${(revision += 1)}-${occurrence.id.slice(-4)}`; };

  const setStatus = (occurrence: FixtureOccurrence, status: OccurrenceStatus) => {
    occurrence.status = status;
    occurrence.status_label = STATUS_LABEL[status];
    occurrence.connector_completion = null;
    touch(occurrence);
    for (const day of days) {
      day.parent_groups = day.parent_groups.map((group) => rollup(
        { n: Number(group.parent_behavior_id.slice(-12)), title: group.title },
        group.slot_key,
        group.scheduled_time_label,
        group.occurrence_ids.flatMap((id) => find(id) ?? []),
      ));
    }
  };

  const setNote = (occurrence: FixtureOccurrence, note: string) => {
    occurrence.note = note === "" ? null : note;
    touch(occurrence);
  };

  const writes: Record<string, Handler> = {
    set_occurrence_status(args) {
      const occurrence = find(args.occurrence_id);
      if (!occurrence) return errorAnswer("not_found");
      if (args.expected_status !== undefined && args.expected_status !== occurrence.status) return errorAnswer("conflict");
      const previous = occurrence.status;
      setStatus(occurrence, args.status as OccurrenceStatus);
      return answer({ occurrence, previous_status: previous, changed: previous !== occurrence.status });
    },
    set_parent_occurrence_status(args) {
      const targets = ((args.occurrence_ids as unknown[] | undefined) ?? []).map(find);
      if (targets.length === 0 || targets.some((target) => !target)) return errorAnswer("not_found");
      const expected = (args.expected_statuses as { occurrence_id: string; status: string }[] | undefined) ?? [];
      if (expected.some((entry) => find(entry.occurrence_id)?.status !== entry.status)) return errorAnswer("conflict");
      for (const target of targets) setStatus(target!, args.status as OccurrenceStatus);
      return answer({ parent_behavior_id: args.parent_behavior_id, status: args.status, changed: true });
    },
    update_occurrence_note(args) {
      const occurrence = find(args.occurrence_id);
      if (!occurrence) return errorAnswer("not_found");
      if (args.expected_revision !== undefined && args.expected_revision !== occurrence.revision) return errorAnswer("conflict");
      setNote(occurrence, String(args.note ?? ""));
      return answer({ occurrence, changed: true });
    },
  };

  return {
    writes,
    /** Changes one Occurrence's note as another device would, without telling the view. */
    changeNoteElsewhere(id: string, note: string) {
      const target = find(id);
      if (target) setNote(target, note);
    },
    changeElsewhere(name: string, args: Record<string, unknown>) {
      const target = find(args.occurrence_id) ?? find((args.occurrence_ids as unknown[] | undefined)?.[0]);
      if (!target) return;
      if (name === "update_occurrence_note") setNote(target, "Changed on another device.");
      else setStatus(target, target.status === "not_completed" ? "completed" : "not_completed");
    },
  };
}

export type MockDayServer = MockServer & Readonly<{ day(): FixtureDay; changeNoteElsewhere(occurrenceId: string, note: string): void }>;

/** `show_day` over one fixture day. */
export function createDayServer(fixture: FixtureDay): MockDayServer {
  const day = structuredClone(fixture);
  const store = occurrenceStore([day]);
  const showDay = () => answer(day);
  return { ...store, open: showDay, reads: { show_day: showDay }, day: () => structuredClone(day) };
}

export type MockNeedsDecisionServer = MockServer & Readonly<{
  days(): FixtureNeedsDecision["days"];
  changeNoteElsewhere(occurrenceId: string, note: string): void;
  /** Later `show_needs_decision` calls fail with this error code, until it is null again. */
  failReads(code: string | null): void;
}>;

/** `show_needs_decision` over every fixture day, paged as the server pages it. */
export function createNeedsDecisionServer(fixture: FixtureNeedsDecision, openDays = 5): MockNeedsDecisionServer {
  const all = structuredClone(fixture);
  const store = occurrenceStore(all.days);
  let failure: string | null = null;
  const page: Handler = (args) => {
    if (failure) return errorAnswer(failure, failure === "rate_limited" ? { retry_after_seconds: 1 } : {});
    const before = (args.before_local_date as string | undefined) ?? null;
    const earlier = all.days.filter((day) => before === null || day.local_date < before);
    const days = earlier.slice(0, (args.max_days as number | undefined) ?? 5);
    const more = earlier.length > days.length;
    const outstanding = all.days.flatMap((day) => day.occurrences).filter((occurrence) => occurrence.status === "unresolved").length;
    return answer({
      ...all, days, before_local_date: before, has_more_days: more, next_before_local_date: more ? days.at(-1)!.local_date : null,
      total_count: Math.min(outstanding, 100), truncated: outstanding > 100,
    });
  };
  return {
    ...store, open: () => page({ max_days: openDays }), reads: { show_needs_decision: page },
    days: () => structuredClone(all.days), failReads: (code) => { failure = code; },
  };
}
