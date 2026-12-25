// Stand-in Cadence servers for the bench page and the tests, one per view. Each holds
// fixture days and applies writes to them with the real preconditions. Never shipped in a
// view bundle.
import moves from "../../core/src/notices/catalog/move-for-today.json";
import opportunityWords from "../../core/src/notices/catalog/opportunity.json";
import { formatClockTimeLabel } from "../../core/src/services/schedule";
import { summarizeRecurrenceRule } from "../../core/src/services/behavior-values";
import type { OccurrenceStatus } from "./contract";
import { addedOccurrence, rollup, STATUS_LABEL, zonedInstant, zonedLabel, type FixtureAdherenceSet, type FixtureBehaviorPreview, type FixtureDay, type FixtureNeedsDecision, type FixtureOccurrence, type FixtureParentGroup, type FixtureProposal } from "./fixtures";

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
    writes, find, touch,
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

/** `show_day` over one fixture day. The v2 view reads more of the same day and has more writes. */
export function createDayServer(fixture: FixtureDay): MockDayServer {
  const day = structuredClone(fixture);
  const { writes, changeNoteElsewhere, changeElsewhere } = occurrenceStore([day]);
  const showDay = () => answer(day);
  return { writes, changeNoteElsewhere, changeElsewhere, open: showDay, reads: { show_day: showDay }, day: () => structuredClone(day) };
}

export type MockDayV2Server = MockDayServer & Readonly<{
  changeDayNoteElsewhere(note: string): void;
  /** Someone else takes this time: a move to it is refused. */
  takeTime(time: string): void;
  /** Later `show_day` calls fail with this error code, until it is null again. */
  failReads(code: string | null): void;
}>;

/** `show_day` with the free times, and the day note, move and opportunity writes. */
export function createDayV2Server(fixture: FixtureDay, freeTimes: readonly string[] = ["12:30", "17:15", "19:00"]): MockDayV2Server {
  const day = structuredClone(fixture);
  const { find, touch, ...store } = occurrenceStore([day]);
  const taken = new Set<string>();
  let failure: string | null = null;
  let revision = 1;
  let added = 0;
  const refuse = (message: string, extra: object) => answer({ outcome: "refused", refusal: { reason: "refused", message, alternatives: [] }, ...extra });
  const saveDayNote = (note: string) => {
    day.day_note = note.trim() === "" ? null : note;
    day.day_note_revision = `r${(revision += 1)}-day`;
  };
  const showDay: Handler = (args) => {
    if (failure) return errorAnswer(failure, failure === "rate_limited" ? { retry_after_seconds: 1 } : {});
    const id = args.move_options_for as string | undefined;
    const target = find(id);
    const current = target && new Date(target.effective_start_at).toISOString();
    const free = target?.status === "unresolved" ? freeTimes.filter((time) => !taken.has(time) && new Date(zonedInstant(time)).toISOString() !== current) : [];
    return answer({ ...day, move_options: id ? { occurrence_id: id, start_times: free } : null });
  };
  return {
    ...store, open: () => showDay({}), reads: { show_day: showDay },
    writes: {
      ...store.writes,
      update_day_note(args) {
        if (args.expected_revision !== undefined && args.expected_revision !== day.day_note_revision) return errorAnswer("conflict");
        saveDayNote(String(args.note));
        return answer({ local_date: args.local_date, changed: true });
      },
      move_occurrence_for_day(args) {
        const target = find(args.occurrence_id);
        if (!target) return errorAnswer("not_found");
        if (args.expected_revision !== target.revision) return refuse(moves.notices["move.refused.revision-changed"].text, { occurrence: target, move: null });
        if (taken.has(String(args.start_time))) return refuse(moves.notices["move.refused.slot-taken"].text, { occurrence: target, move: null });
        const start = zonedInstant(String(args.start_time));
        target.move = { planned_start_at: target.scheduled_for, start_at: start, end_at: start };
        target.effective_start_at = start;
        // As on the server, a moved item's label is its new time.
        target.schedule = { ...target.schedule, label: formatClockTimeLabel(String(args.start_time)) };
        touch(target);
        return answer({ outcome: "moved", occurrence: target, move: {}, refusal: null });
      },
      revert_occurrence_move(args) {
        const target = find(args.occurrence_id);
        if (!target) return errorAnswer("not_found");
        if (args.expected_revision !== target.revision) return refuse(moves.notices["move.refused.revision-changed"].text, { occurrence: target, move: null });
        target.move = null;
        target.effective_start_at = target.scheduled_for;
        target.schedule = { ...target.schedule, label: zonedLabel(target.effective_start_at) };
        touch(target);
        return answer({ outcome: "undone", occurrence: target, move: {}, refusal: null });
      },
      add_opportunity_occurrence(args) {
        const behavior = day.opportunities.behaviors.find((entry) => entry.behavior_id === args.behavior_id);
        if (!behavior) return errorAnswer("not_found");
        const time = args.mark_completed ? "09:00" : String(args.start_time);
        const row = addedOccurrence((added += 1), behavior, zonedInstant(time), formatClockTimeLabel(time), args.mark_completed === true);
        day.occurrences.push(row);
        return answer({ outcome: args.mark_completed ? "logged" : "added", occurrence: row, refusal: null });
      },
      remove_opportunity_occurrence(args) {
        const target = find(args.occurrence_id);
        if (!target) return errorAnswer("not_found");
        if (args.expected_revision !== target.revision) {
          return refuse(opportunityWords.notices["opportunity.remove-refused.changed"].text.replace("{title}", target.behavior_title), { occurrence: target });
        }
        day.occurrences.splice(day.occurrences.indexOf(target), 1);
        return answer({ outcome: "removed", occurrence: target, refusal: null });
      },
    },
    changeElsewhere(name, args) {
      if (name === "update_day_note") saveDayNote("Changed on another device.");
      else if (name === "add_opportunity_occurrence") day.opportunities.behaviors = day.opportunities.behaviors.filter((entry) => entry.behavior_id !== args.behavior_id);
      else if (name in store.writes) store.changeElsewhere(name, args);
      else { const target = find(args.occurrence_id); if (target) touch(target); }
    },
    day: () => structuredClone(day),
    changeDayNoteElsewhere: saveDayNote,
    takeTime: (time) => { taken.add(time); },
    failReads: (code) => { failure = code; },
  };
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

type CreateArguments = Extract<FixtureBehaviorPreview["write"], { tool: "create_behavior" }>["arguments"];
type Schedules = NonNullable<CreateArguments["schedules"]>;
const PRESET_LABELS = { morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night" } as const;

function scheduleText(schedules: Schedules = []): string | null {
  return schedules.map(({ recurrence: rule, time_entries }) => {
    const days = summarizeRecurrenceRule(rule.frequency === "weekly" ? { frequency: "weekly", interval: rule.interval, daysOfWeek: rule.days_of_week }
      : rule.frequency === "monthly" ? { frequency: "monthly", interval: rule.interval, dayOfMonth: rule.day_of_month }
        : rule.frequency === "interval_days" ? { frequency: "interval_days", intervalDays: rule.interval_days } : rule);
    return `${days}, ${time_entries.map((entry) => ("preset" in entry ? PRESET_LABELS[entry.preset] : formatClockTimeLabel(entry.start_time))).join(", ")}`;
  }).join("; ") || null;
}

export type MockPreviewServer = MockServer & Readonly<{
  /** The titles of the Behaviors created. */
  created(): string[];
  stored(): CreateArguments | null;
  /** Later `preview_behavior` calls fail with this error code, until it is null again. */
  failReads(code: string | null): void;
  /** The next write is saved, but its reply says nothing useful, as when a connection drops. */
  loseNextReply(): void;
}>;

/** `preview_behavior` and the two writes over one proposal. The real rules run in tests/mcp-apps-preview-behavior.test.ts. */
export function createPreviewServer(proposal: FixtureProposal): MockPreviewServer {
  const receipts = new Map<string, { input: string; title: string }>();
  let stored: CreateArguments | null = "stored" in proposal ? structuredClone(proposal.stored) : null;
  let revision = 1;
  let previews = 0;
  let failure: string | null = null;
  let loseReply = false;

  const details = (after: CreateArguments, before: CreateArguments | null) => {
    const values = (row: CreateArguments) => ({
      title: row.title, schedule: scheduleText(row.schedules), opportunity: row.is_opportunity ? "Can be added to today when there is room" : null,
      length: row.default_duration_minutes ? `${row.default_duration_minutes} min` : null, reminders: "Browser notifications, at scheduled start",
      ends: row.end_on ?? null, description: row.description ?? null,
    });
    const now = values(after);
    const earlier = before && values(before);
    return (Object.keys(now) as (keyof typeof now)[]).flatMap((field) => {
      const previous = earlier?.[field] ?? null;
      const changed = earlier !== null && now[field] !== previous;
      return changed || (now[field] !== null && field !== "title") ? [{ field, value: now[field], previous, changed }] : [];
    });
  };

  const preview: Handler = (args) => {
    if (failure) return errorAnswer(failure);
    const input = args as { create?: CreateArguments; update?: Partial<CreateArguments> & { behavior_id: string } };
    const { behavior_id, ...patch } = input.update ?? { behavior_id: "" };
    const after = (input.create ?? { ...stored!, ...patch }) as CreateArguments;
    const only = after.schedules?.length === 1 ? after.schedules[0]! : null;
    const rule = only?.recurrence;
    if (!after.title.trim() || (rule?.frequency === "weekly" && rule.days_of_week.length === 0)) return errorAnswer("invalid_input");
    const entry = only?.time_entries.length === 1 ? only.time_entries[0]! : null;
    const time = entry?.kind === "exact" ? entry.start_time : null;
    const days = rule?.frequency === "weekly" ? [...rule.days_of_week] : null;
    previews += 1;
    return answer({
      mode: input.create ? "create" : "update",
      proposal_id: `00000000-0000-4000-9000-${String(previews).padStart(12, "0")}`,
      title: after.title.trim(),
      details: details(after, input.create ? null : stored),
      steps: (after.sub_behaviors ?? []).map((step) => ({ title: step.title, follows_parent: !step.schedules, schedule: scheduleText(step.schedules ?? after.schedules) })),
      edit: {
        title: after.title.trim(), start_time: time, days_of_week: days,
        is_opportunity: after.sub_behaviors || !after.schedules?.length ? null : after.is_opportunity === true,
        schedules: time !== null || days ? after.schedules! : null,
      },
      write: input.create ? { tool: "create_behavior", arguments: input.create }
        : { tool: "update_behavior", arguments: { ...patch, behavior_id, expected_revision: `r${revision}` } },
    } satisfies FixtureBehaviorPreview);
  };
  const reply = (body: object): ToolAnswer => {
    if (!loseReply) return answer(body);
    loseReply = false;
    return { isError: true, content: [{ type: "text", text: "Connection lost" }] };
  };

  return {
    open: () => preview("create" in proposal ? { create: proposal.create } : { update: proposal.update }),
    reads: { preview_behavior: preview },
    writes: {
      create_behavior({ idempotency_key, ...args }) {
        const key = String(idempotency_key);
        const receipt = receipts.get(key);
        if (receipt && receipt.input !== JSON.stringify(args)) return errorAnswer("idempotency_key_reused");
        if (!receipt) receipts.set(key, { input: JSON.stringify(args), title: String(args.title) });
        return reply({ behavior: { title: args.title } });
      },
      update_behavior(args) {
        if (args.expected_revision !== `r${revision}`) return errorAnswer("conflict");
        const patch = Object.fromEntries(Object.entries(args).filter(([key]) => !["behavior_id", "expected_revision", "idempotency_key"].includes(key)));
        stored = { ...stored!, ...patch };
        revision += 1;
        return reply({ behavior: { title: stored.title }, changed: true });
      },
    },
    changeElsewhere() {
      if (stored) stored = { ...stored, title: "Gym, renamed elsewhere" };
      revision += 1;
    },
    created: () => [...receipts.values()].map((receipt) => receipt.title),
    stored: () => structuredClone(stored),
    failReads: (code) => { failure = code; },
    loseNextReply: () => { loseReply = true; },
  };
}

export type MockAdherenceServer = MockServer & Readonly<{
  /** Later `show_adherence` calls fail with this error code, until it is null again. */
  failReads(code: string | null): void;
}>;

/** `show_adherence` over fixed ranges. The view has no write. */
export function createAdherenceServer(fixture: FixtureAdherenceSet): MockAdherenceServer {
  let failure: string | null = null;
  return {
    open: () => answer(fixture.open),
    reads: {
      show_adherence(args) {
        if (failure) return errorAnswer(failure, failure === "rate_limited" ? { retry_after_seconds: 1 } : {});
        return answer(args.days === 30 ? fixture.month : args.days === 7 ? fixture.week : fixture.open);
      },
    },
    writes: {},
    changeElsewhere: () => undefined,
    failReads: (code) => { failure = code; },
  };
}
