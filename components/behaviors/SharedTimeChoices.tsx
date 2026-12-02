import type { SharedTimeOption } from "./behavior-list-state";

export function SharedTimeChoices({ times, selected, onChange, prefix = "" }: Readonly<{
  times: readonly SharedTimeOption[];
  /** A legacy follower selects every time, including times added later. */
  selected: readonly string[] | null;
  onChange: (ids: string[]) => void;
  prefix?: string;
}>) {
  const ids = selected ?? times.map((time) => time.slotId);
  return (
    <fieldset className="flex min-w-0 flex-wrap gap-x-4">
      <legend className="text-sm">Shared times</legend>
      {times.map(({ slotId, name, label }) => (
        <label key={slotId} className="inline-flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="checkbox" name={`${prefix}routine_slot_id`} value={slotId} checked={ids.includes(slotId)}
            className="h-4 w-4 accent-[var(--primary)]"
            onChange={(event) => onChange(event.target.checked ? [...ids, slotId] : ids.filter((id) => id !== slotId))} />
          {name}{label && ` · ${label}`}
        </label>
      ))}
    </fieldset>
  );
}
