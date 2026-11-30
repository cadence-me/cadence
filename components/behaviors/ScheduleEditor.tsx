"use client";

import type { BehaviorRecurrenceFormDefaults, BehaviorRecurrenceKind, BehaviorView } from "@/lib/types/behavior";
import type { Weekday } from "@/lib/types/recurrence";
import { TIME_RANGE_PRESETS, TIME_RANGE_PRESET_LIST, type TimeRangePreset } from "@/lib/types/schedule";
import { COMPACT_UNDERLINED_FIELD_CONTROL_CLASS } from "@/lib/ui/field-classes";

export type TimeEntryRow = {
  key: string;
  id: string;
  kind: "exact" | "range";
  name?: string;
  exactTime: string;
  rangeStart: string;
  rangeEnd: string;
  rangePreset: TimeRangePreset | null;
};

export type ScheduleFormRow = {
  key: string;
  id: string;
  recurrenceDefaults: BehaviorRecurrenceFormDefaults;
  recurrenceKind: BehaviorRecurrenceKind;
  timeEntries: TimeEntryRow[];
};

const DEFAULT_RECURRENCE: BehaviorRecurrenceFormDefaults = {
  kind: "daily",
  dailyInterval: 1,
  everyDays: 2,
  weeklyInterval: 1,
  weeklyDays: ["monday"],
  monthlyInterval: 1,
  monthlyDay: 1,
};

const WEEKDAY_OPTIONS: Array<{ value: Weekday; label: string }> = [
  { value: "monday", label: "Mon" },
  { value: "tuesday", label: "Tue" },
  { value: "wednesday", label: "Wed" },
  { value: "thursday", label: "Thu" },
  { value: "friday", label: "Fri" },
  { value: "saturday", label: "Sat" },
  { value: "sunday", label: "Sun" },
];
const MAX_SCHEDULE_ROWS = 6;
const MAX_TIME_ENTRIES_PER_SCHEDULE = 8;

export function nameScheduleRows(rows: ScheduleFormRow[]): ScheduleFormRow[] {
  const used = new Set(rows.flatMap((row) => row.timeEntries.map((entry) => entry.name)));
  let next = 1;
  return rows.map((row) => ({
    ...row,
    timeEntries: row.timeEntries.map((entry) => {
      let name = entry.name;
      if (name === undefined) {
        while (used.has(`Time ${next}`)) next++;
        name = `Time ${next++}`;
      }
      return { ...entry, id: entry.id || crypto.randomUUID(), name };
    }),
  }));
}

export function ScheduleEditor({ rows, onChange, prefix = "", named = false, hidden = false }: Readonly<{
  rows: ScheduleFormRow[];
  onChange: (rows: ScheduleFormRow[]) => void;
  prefix?: string;
  named?: boolean;
  hidden?: boolean;
}>) {
  function change(next: ScheduleFormRow[]) {
    onChange(named ? nameScheduleRows(next) : next);
  }
  function update(key: string, patch: Partial<ScheduleFormRow>) {
    change(rows.map((row) => row.key === key ? { ...row, ...patch } : row));
  }
  return (
    <>
      <input type="hidden" name={`${prefix}behavior_schedule_count`} value={rows.length} />
      <div className="divide-y divide-line" hidden={hidden || !rows.length}>
        {rows.map((row, index) => (
          <ScheduleRowEditor key={row.key} schedule={row} index={index} prefix={prefix} named={named}
            canRemoveSchedule={rows.length > 1}
            onScheduleChange={(patch) => update(row.key, patch)}
            onRemoveSchedule={() => change(rows.filter((item) => item.key !== row.key))}
            onAddTime={() => update(row.key, { timeEntries: [...row.timeEntries, newExactTimeEntry(nextTimeEntryStart(row.timeEntries))] })}
            onTimeChange={(entryKey, patch) => update(row.key, { timeEntries: row.timeEntries.map((entry) =>
              entry.key === entryKey ? { ...entry, ...patch } : entry) })}
            onRemoveTime={(entryKey) => update(row.key, { timeEntries: row.timeEntries.filter((entry) => entry.key !== entryKey) })}
          />
        ))}
      </div>
      <div className="grid gap-2 text-sm" hidden={hidden}>
        <button type="button" onClick={() => change([...rows, defaultScheduleRow()])}
          disabled={rows.length >= MAX_SCHEDULE_ROWS} className="product-action product-action-primary justify-self-start">
          Add schedule
        </button>
      </div>
    </>
  );
}

function ScheduleRowEditor({
  schedule,
  index,
  prefix,
  named,
  canRemoveSchedule,
  onScheduleChange,
  onRemoveSchedule,
  onAddTime,
  onTimeChange,
  onRemoveTime,
}: Readonly<{
  schedule: ScheduleFormRow;
  index: number;
  prefix: string;
  named: boolean;
  canRemoveSchedule: boolean;
  onScheduleChange: (
    update: Partial<Pick<ScheduleFormRow, "recurrenceKind" | "recurrenceDefaults">>,
  ) => void;
  onRemoveSchedule: () => void;
  onAddTime: () => void;
  onTimeChange: (
    entryKey: string,
    update: Partial<Omit<TimeEntryRow, "key" | "id">>,
  ) => void;
  onRemoveTime: (entryKey: string) => void;
}>) {
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(9rem,12rem)_minmax(9rem,1fr)_minmax(18rem,1.4fr)] lg:items-start lg:gap-3">
      <input
        type="hidden"
        name={`${prefix}behavior_schedule_id_${index}`}
        value={schedule.id}
      />

      <label className="grid gap-1 text-sm lg:flex lg:min-h-8 lg:items-center lg:gap-3">
        <span className="shrink-0">Recurrence</span>
        <select
          name={`${prefix}schedule_${index}_recurrence_kind`}
          value={schedule.recurrenceKind}
          onChange={(event) =>
            onScheduleChange({
              recurrenceKind: event.currentTarget.value as BehaviorRecurrenceKind,
            })
          }
          className="min-h-8 min-w-0 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground lg:flex-1"
        >
          <option value="daily">Daily</option>
          <option value="every_days">Every few days</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
        </select>
      </label>

      <RecurrenceDetailFields schedule={schedule} prefix={`${prefix}schedule_${index}`}
        onChange={(patch) => onScheduleChange({ recurrenceDefaults: { ...schedule.recurrenceDefaults, ...patch } })} />

      <div className="grid gap-3">
        <span className="sr-only">Times</span>
        <input
          type="hidden"
          name={`${prefix}schedule_${index}_time_entry_count`}
          value={schedule.timeEntries.length}
        />
        <div className="grid gap-2">
          {schedule.timeEntries.map((entry, entryIndex) => (
            <TimeEntryEditor
              key={entry.key}
              prefix={`${prefix}schedule_${index}_time_entry`}
              named={named}
              scheduleIndex={index}
              entryIndex={entryIndex}
              entry={entry}
              canRemove={schedule.timeEntries.length > 1}
              onChange={(update) => onTimeChange(entry.key, update)}
              onRemove={() => onRemoveTime(entry.key)}
            />
          ))}
        </div>
        <div className="justify-self-start text-xs">
          <button
            type="button"
            onClick={onAddTime}
            disabled={schedule.timeEntries.length >= MAX_TIME_ENTRIES_PER_SCHEDULE}
            className="product-action product-action-primary"
          >
            Add time
          </button>
        </div>
        {canRemoveSchedule ? (
          <div className="justify-self-start text-xs">
            <button
              type="button"
              onClick={onRemoveSchedule}
              className="product-action product-action-danger"
            >
              Remove schedule
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RecurrenceDetailFields({
  schedule,
  prefix,
  onChange,
}: Readonly<{
  schedule: ScheduleFormRow;
  prefix: string;
  onChange: (patch: Partial<BehaviorRecurrenceFormDefaults>) => void;
}>) {
  const defaults = schedule.recurrenceDefaults;

  if (schedule.recurrenceKind === "weekly") {
    return (
      <div className="grid gap-3">
        <NumberField
          label="Every"
          name={`${prefix}_weekly_interval`}
          value={defaults.weeklyInterval} onChange={(value) => onChange({ weeklyInterval: value })}
          suffix="weeks"
        />
        <div className="grid gap-2">
          <span className="text-sm text-foreground">On</span>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {WEEKDAY_OPTIONS.map((weekday) => (
              <label
                key={weekday.value}
                className="inline-flex min-h-8 items-center gap-1.5 py-1 pr-2 text-sm"
              >
                <input
                  type="checkbox"
                  name={`${prefix}_weekly_days`}
                  value={weekday.value}
                  checked={defaults.weeklyDays.includes(weekday.value)}
                  onChange={(event) => onChange({ weeklyDays: event.target.checked
                    ? [...defaults.weeklyDays, weekday.value] : defaults.weeklyDays.filter((day) => day !== weekday.value) })}
                  className="h-4 w-4 accent-[var(--primary)]"
                />
                {weekday.label}
              </label>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (schedule.recurrenceKind === "monthly") {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <NumberField
          label="Every"
          name={`${prefix}_monthly_interval`}
          value={defaults.monthlyInterval} onChange={(value) => onChange({ monthlyInterval: value })}
          suffix="months"
        />
        <NumberField
          label="Day"
          name={`${prefix}_monthly_day`}
          value={defaults.monthlyDay} onChange={(value) => onChange({ monthlyDay: value })}
          max={31}
        />
      </div>
    );
  }

  if (schedule.recurrenceKind === "every_days") {
    return (
      <NumberField
        label="Every"
        name={`${prefix}_every_days`}
        value={defaults.everyDays} onChange={(value) => onChange({ everyDays: value })}
        suffix="days"
      />
    );
  }

  return (
    <NumberField
      label="Every"
      name={`${prefix}_daily_interval`}
      value={defaults.dailyInterval} onChange={(value) => onChange({ dailyInterval: value })}
      suffix="days"
    />
  );
}

function TimeEntryEditor({
  prefix,
  named,
  scheduleIndex,
  entryIndex,
  entry,
  canRemove,
  onChange,
  onRemove,
}: Readonly<{
  prefix: string;
  named: boolean;
  scheduleIndex: number;
  entryIndex: number;
  entry: TimeEntryRow;
  canRemove: boolean;
  onChange: (update: Partial<Omit<TimeEntryRow, "key" | "id">>) => void;
  onRemove: () => void;
}>) {
  const rangePresetValue = entry.rangePreset ?? "custom";

  return (
    <div className="grid gap-2 text-sm">
      <input
        type="hidden"
        name={`${prefix}_id_${entryIndex}`}
        value={entry.id}
      />

      {named && (
        <label className="grid gap-1">
          Time name
          <input type="text" name={`routine_name_${entry.id}`} value={entry.name ?? ""} required
            onChange={(event) => onChange({ name: event.target.value })} className={COMPACT_UNDERLINED_FIELD_CONTROL_CLASS} />
        </label>
      )}
      <div className="grid gap-2 sm:grid-cols-[minmax(8rem,10rem)_minmax(0,1fr)]">
        <select
          name={`${prefix}_kind_${entryIndex}`}
          value={entry.kind}
          aria-label={`Schedule ${scheduleIndex + 1}, time ${entryIndex + 1} mode`}
          onChange={(event) => {
            const nextKind = event.currentTarget.value as TimeEntryRow["kind"];

            if (nextKind === "range") {
              const defaultPreset = TIME_RANGE_PRESETS.morning;

              onChange({
                kind: "range",
                rangePreset: defaultPreset.preset,
                rangeStart: defaultPreset.startTime,
                rangeEnd: defaultPreset.endTime,
              });
              return;
            }

            onChange({ kind: "exact", rangePreset: null });
          }}
          className="min-h-8 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
        >
          <option value="exact">Exact time</option>
          <option value="range">Time range</option>
        </select>

        {entry.kind === "exact" ? (
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-2][0-9]:[0-5][0-9]"
            placeholder="HH:MM"
            name={`${prefix}_exact_time_${entryIndex}`}
            value={entry.exactTime}
            required
            onChange={(event) =>
              onChange({ exactTime: event.currentTarget.value })
            }
            aria-label="Exact time"
            className="min-h-8 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
          />
        ) : (
          <div className="grid gap-2">
            <select
              name={`${prefix}_range_preset_${entryIndex}`}
              value={rangePresetValue}
              onChange={(event) => {
                const preset = event.currentTarget.value;

                if (!isTimeRangePresetValue(preset)) {
                  onChange({ rangePreset: null });
                  return;
                }

                const definition = TIME_RANGE_PRESETS[preset];

                onChange({
                  rangePreset: preset,
                  rangeStart: definition.startTime,
                  rangeEnd: definition.endTime,
                });
              }}
              aria-label="Time range"
              className="min-h-8 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
            >
              <option value="custom">Custom range</option>
              {TIME_RANGE_PRESET_LIST.map((preset) => (
                <option key={preset.preset} value={preset.preset}>
                  {preset.label}
                </option>
              ))}
            </select>

            {entry.rangePreset ? null : (
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-2][0-9]:[0-5][0-9]"
                  placeholder="Start HH:MM"
                  name={`${prefix}_range_start_${entryIndex}`}
                  value={entry.rangeStart}
                  required
                  onChange={(event) =>
                    onChange({
                      rangeStart: event.currentTarget.value,
                      rangePreset: null,
                    })
                  }
                  aria-label="Range start"
                  className="min-h-8 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-2][0-9]:[0-5][0-9]"
                  placeholder="End HH:MM"
                  name={`${prefix}_range_end_${entryIndex}`}
                  value={entry.rangeEnd}
                  required
                  onChange={(event) =>
                    onChange({
                      rangeEnd: event.currentTarget.value,
                      rangePreset: null,
                    })
                  }
                  aria-label="Range end"
                  className="min-h-8 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {canRemove ? (
        <button
          type="button"
          onClick={onRemove}
          className="product-action product-action-secondary justify-self-start text-[11px] leading-4"
        >
          Remove time
        </button>
      ) : null}
    </div>
  );
}

function NumberField({
  label,
  name,
  value,
  onChange,
  suffix,
  max = 999,
}: Readonly<{
  label: string;
  name: string;
  value: number;
  onChange: (value: number) => void;
  suffix?: string;
  max?: number;
}>) {
  return (
    <label className="flex min-h-8 items-center gap-2 text-sm">
      <span className="shrink-0">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <input
          type="number"
          name={name}
          value={value || ""}
          onChange={(event) => onChange(Number(event.target.value))}
          min={1}
          max={max}
          step={1}
          className="min-h-8 w-16 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground"
        />
        {suffix ? <span className="break-words text-sm text-muted-readable">{suffix}</span> : null}
      </span>
    </label>
  );
}

export function defaultScheduleRow(): ScheduleFormRow {
  return {
    key: crypto.randomUUID(),
    id: "",
    recurrenceDefaults: DEFAULT_RECURRENCE,
    recurrenceKind: "daily",
    timeEntries: [newExactTimeEntry("09:00")],
  };
}

export function initialScheduleRows(behavior?: BehaviorView): ScheduleFormRow[] {
  const schedules = behavior?.schedules ?? [];

  if (schedules.length === 0 && (behavior?.isOpportunity || behavior?.routineSchedule?.kind === "parent")) {
    return [];
  }

  if (schedules.length === 0) {
    return [
      {
        key: "schedule-0",
        id: "",
        recurrenceDefaults: behavior?.recurrenceDefaults ?? DEFAULT_RECURRENCE,
        recurrenceKind: behavior?.recurrenceDefaults.kind ?? "daily",
        timeEntries: [
          newExactTimeEntry(behavior?.scheduledTime || "09:00", "entry-0"),
        ],
      },
    ];
  }

  return schedules.map((schedule, index) => ({
    key: schedule.id || `schedule-${index}`,
    id: schedule.id,
    recurrenceDefaults: schedule.recurrenceDefaults,
    recurrenceKind: schedule.recurrenceDefaults.kind,
    timeEntries: schedule.timeEntries.map((entry, entryIndex) => {
      const name = behavior?.routineSchedule?.kind === "parent"
        ? behavior.routineSchedule.times.find((time) => time.slotId === entry.id)?.name : undefined;
      if (entry.kind === "range") {
        return {
          key: entry.id || `entry-${index}-${entryIndex}`,
          id: entry.id,
          name,
          kind: "range",
          exactTime: "09:00",
          rangeStart: entry.startTime,
          rangeEnd: entry.endTime ?? nextHalfHour(entry.startTime),
          rangePreset: entry.preset,
        };
      }

      return {
        key: entry.id || `entry-${index}-${entryIndex}`,
        id: entry.id,
        name,
        kind: "exact",
        exactTime: entry.startTime,
        rangeStart: entry.startTime,
        rangeEnd: nextHalfHour(entry.startTime),
        rangePreset: null,
      };
    }),
  }));
}

export function resetBehaviorScheduleDraft(
  _currentRows: readonly ScheduleFormRow[],
  behavior?: BehaviorView,
): ScheduleFormRow[] {
  return initialScheduleRows(behavior);
}

function newExactTimeEntry(time: string, key: string = crypto.randomUUID()): TimeEntryRow {
  return {
    key,
    id: "",
    kind: "exact",
    exactTime: time,
    rangeStart: time,
    rangeEnd: nextHalfHour(time),
    rangePreset: null,
  };
}

function nextTimeEntryStart(entries: TimeEntryRow[]): string {
  const lastEntry = entries.at(-1);

  if (!lastEntry) {
    return "09:00";
  }

  return nextHalfHour(
    lastEntry.kind === "exact" ? lastEntry.exactTime : lastEntry.rangeStart,
  );
}

function nextHalfHour(time: string): string {
  const [hourValue = "0", minuteValue = "0"] = time.split(":");
  const totalMinutes =
    Number(hourValue) * 60 + Number(minuteValue) + 30;
  const normalized = totalMinutes % (24 * 60);
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function isTimeRangePresetValue(value: string): value is TimeRangePreset {
  return TIME_RANGE_PRESET_LIST.some((preset) => preset.preset === value);
}
