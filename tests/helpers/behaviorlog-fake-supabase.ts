import { vi } from "vitest";

export const FAKE_USER_ID = "11111111-1111-4111-8111-111111111111";
export const FAKE_IMPORT_RUN_ID = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
export type FakeTables = Record<string, Row[]>;

/** Supabase stub whose `from().insert().select().single()` resolves `data`. */
export function createInsertClient(data: unknown) {
  const single = vi.fn(async () => ({ data, error: null }));
  const insert = vi.fn(() => ({ select: vi.fn(() => ({ single })) }));
  const from = vi.fn(() => ({ insert }));
  return { supabase: { from } as never, from, insert };
}

export function createUpsertClient() {
  const upsert = vi.fn(async () => ({ error: null }));
  const from = vi.fn(() => ({ upsert }));
  return { supabase: { from } as never, from, upsert };
}

export function createUpdateClient(data: unknown) {
  const maybeSingle = vi.fn(async () => ({ data, error: null }));
  const builder = { eq: vi.fn(() => builder), select: vi.fn(() => ({ maybeSingle })) };
  const update = vi.fn(() => builder);
  const from = vi.fn(() => ({ update }));
  return { supabase: { from } as never, from, update, eq: builder.eq };
}

type GraphArgs = {
  target_behavior_id?: string;
  behavior_payload?: Row;
  definition_event_plan?: Row;
  configuration_event_plan?: Row | null;
  schedule_graph?: Row[];
};

/**
 * In-memory Supabase client for the BehaviorLog import write service: table rows,
 * a chainable query builder and the two atomic schedule-graph RPCs.
 */
export function createApplyClient(input: {
  importMode?: "create_missing_only" | "merge_by_user_approved_plan";
  dryRunSummary?: Row;
  seed?: Partial<FakeTables>;
} = {}) {
  const seed = input.seed ?? {};
  const tables: FakeTables = {
    behaviorlog_import_runs: [{
      id: FAKE_IMPORT_RUN_ID, user_id: FAKE_USER_ID, import_mode: input.importMode ?? "create_missing_only",
      status: "previewed", dry_run_summary: input.dryRunSummary ?? { valid: true, errorCount: 0 },
      failure_message: null, completed_at: null,
    }],
    behaviorlog_import_record_mappings: [],
    categories: [{ id: "category-grooming", user_id: FAKE_USER_ID, name: "Grooming", sort_order: 1 }],
    behaviors: seed.behaviors ?? [],
    behavior_definition_events: seed.behavior_definition_events ?? [],
    behavior_configuration_events: [],
    behavior_schedules: [],
    behavior_schedule_slots: seed.behavior_schedule_slots ?? [],
    occurrences: seed.occurrences ?? [],
    occurrence_status_events: seed.occurrence_status_events ?? [],
    imported_interventions: [],
    reminder_deliveries: [],
  };
  const counters = new Map<string, number>();
  const from = vi.fn((table: string) => new FakeQuery(table, tables, counters));
  const pushConfiguration = (plan: Row, behaviorId: unknown) => tables.behavior_configuration_events.push({
    ...plan, id: `behavior_configuration_events-${tables.behavior_configuration_events.length + 1}`,
    user_id: FAKE_USER_ID, behavior_id: behaviorId,
  });
  const rpc = vi.fn(async (functionName: string, args: GraphArgs) => {
    if (functionName === "update_behavior_with_schedule_graph") {
      const behavior = tables.behaviors.find((candidate) => candidate.id === args.target_behavior_id);
      if (!behavior || !args.behavior_payload || !args.schedule_graph) return { data: null, error: null };
      Object.assign(behavior, args.behavior_payload, {
        updated_at: args.configuration_event_plan?.recorded_at ?? behavior.updated_at,
      });
      installFakeScheduleGraph(tables, behavior, args.schedule_graph, counters);
      if (args.configuration_event_plan) pushConfiguration(args.configuration_event_plan, args.target_behavior_id);
      return { data: behavior, error: null };
    }
    if (functionName !== "create_behavior_with_schedule_graph") {
      return { data: null, error: new Error(`Unsupported fake RPC ${functionName}.`) };
    }
    const { behavior_payload: payload, definition_event_plan: plan, configuration_event_plan: configuration } = args;
    if (!payload || !plan || !configuration || !args.schedule_graph) {
      return { data: null, error: new Error("Missing atomic behavior definition payload.") };
    }
    const behaviorId = `behaviors-${tables.behaviors.length + 1}`;
    const createdAt = payload.created_at ?? plan.recorded_at;
    const behavior: Row = { ...payload, id: behaviorId, user_id: FAKE_USER_ID, created_at: createdAt,
      updated_at: createdAt, category: null, schedules: [], schedule_slots: [] };
    tables.behaviors.push(behavior);
    tables.behavior_definition_events.push({
      id: `behavior_definition_events-${tables.behavior_definition_events.length + 1}`,
      user_id: FAKE_USER_ID, behavior_id: behaviorId,
      previous_title: plan.previous_title, next_title: plan.next_title,
      previous_description: plan.previous_description, next_description: plan.next_description,
      changed_fields: plan.changed_fields, recorded_at: plan.recorded_at, source: plan.source, reason: plan.reason,
      created_at: createdAt, updated_at: createdAt,
    });
    pushConfiguration(configuration, behaviorId);
    installFakeScheduleGraph(tables, behavior, args.schedule_graph, counters);
    return { data: behavior, error: null };
  });
  return { supabase: { from, rpc } as never, tables, from, rpc };
}

function installFakeScheduleGraph(tables: FakeTables, behavior: Row, graph: Row[], counters: Map<string, number>): void {
  const behaviorId = String(behavior.id);
  const stamps = { user_id: FAKE_USER_ID, behavior_id: behaviorId };
  const times = { created_at: behavior.created_at, updated_at: behavior.updated_at };
  const idFor = (value: unknown, table: string) => typeof value === "string" ? value : `${table}-${nextFakeId(counters, table)}`;
  tables.behavior_schedules = tables.behavior_schedules.filter((row) => row.behavior_id !== behaviorId);
  tables.behavior_schedule_slots = tables.behavior_schedule_slots.filter((row) => row.behavior_id !== behaviorId);
  const schedules = graph.map((entry) => {
    const scheduleId = idFor(entry.id, "behavior_schedules");
    const slots = (entry.time_entries as Row[]).map((time) => ({
      id: idFor(time.id, "behavior_schedule_slots"), ...stamps, behavior_schedule_id: scheduleId,
      kind: time.kind, preset: time.preset, start_time: time.start_time, end_time: time.end_time,
      sort_order: time.sort_order, ...times,
    }));
    const schedule = { id: scheduleId, ...stamps, recurrence_rule: entry.recurrence_rule,
      sort_order: entry.sort_order, ...times, schedule_slots: slots };
    tables.behavior_schedules.push(schedule);
    tables.behavior_schedule_slots.push(...slots);
    return schedule;
  });
  behavior.schedules = schedules;
  behavior.schedule_slots = schedules.flatMap((schedule) => schedule.schedule_slots);
}

function nextFakeId(counters: Map<string, number>, table: string): number {
  const next = (counters.get(table) ?? 0) + 1;
  counters.set(table, next);
  return next;
}

type Result<T> = { data: T; error: null };

/** Chainable, thenable stand-in for a PostgREST query against `tables`. */
export class FakeQuery {
  private filters: Array<{ column: string; value: unknown }> = [];
  private inFilters: Array<{ column: string; values: unknown[] }> = [];
  private operation: "select" | "insert" | "update" | null = null;
  private values: Row[] = [];
  private updateValue: Row = {};
  private limitCount: number | null = null;
  private rangeBounds: [number, number] | null = null;

  constructor(
    private readonly table: string,
    private readonly tables: FakeTables,
    private readonly counters: Map<string, number>,
  ) {}

  select(): this { this.operation ??= "select"; return this; }
  eq(column: string, value: unknown): this { this.filters.push({ column, value }); return this; }
  in(column: string, values: unknown[]): this { this.inFilters.push({ column, values }); return this; }
  order(): this { return this; }
  limit(count: number): this { this.limitCount = count; return this; }
  range(from: number, to: number): this { this.rangeBounds = [from, to]; return this; }
  insert(values: Row | Row[]): this {
    this.operation = "insert";
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }
  update(value: Row): this { this.operation = "update"; this.updateValue = value; return this; }

  async upsert(values: Row | Row[], options?: { onConflict?: string; ignoreDuplicates?: boolean }): Promise<{ error: null }> {
    const columns = options?.onConflict?.split(",") ?? [];
    for (const row of Array.isArray(values) ? values : [values]) {
      const existing = this.rows().find((candidate) => columns.every((column) => candidate[column] === row[column]));
      if (existing && options?.ignoreDuplicates) continue;
      if (existing) Object.assign(existing, row);
      else this.rows().push(this.withDefaults(row));
    }
    return { error: null };
  }

  async maybeSingle(): Promise<Result<Row | null>> {
    return { data: this.execute()[0] ?? null, error: null };
  }

  async single(): Promise<Result<Row>> {
    const [row] = this.execute();
    if (!row) throw new Error(`No fake row returned from ${this.table}.`);
    return { data: row, error: null };
  }

  then<T1 = Result<Row[]>, T2 = never>(
    onfulfilled?: ((value: Result<Row[]>) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): Promise<T1 | T2> {
    return Promise.resolve({ data: this.execute(), error: null as null }).then(onfulfilled, onrejected);
  }

  private execute(): Row[] {
    if (this.operation === "insert") {
      const inserted = this.values.map((row) => this.withDefaults(row));
      this.rows().push(...inserted);
      return inserted;
    }
    const rows = this.filtered();
    if (this.operation === "update") for (const row of rows) Object.assign(row, this.updateValue);
    return rows;
  }

  private filtered(): Row[] {
    const rows = this.rows().filter((row) =>
      this.filters.every((filter) => row[filter.column] === filter.value) &&
      this.inFilters.every((filter) => filter.values.includes(row[filter.column])));
    const limited = this.limitCount === null ? rows : rows.slice(0, this.limitCount);
    return this.rangeBounds ? limited.slice(this.rangeBounds[0], this.rangeBounds[1] + 1) : limited;
  }

  private rows(): Row[] {
    return (this.tables[this.table] ??= []);
  }

  private withDefaults(row: Row): Row {
    return row.id ? { ...row } : { ...row, id: `${this.table}-${nextFakeId(this.counters, this.table)}` };
  }
}
