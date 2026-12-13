import { accountSyncSnapshotKey, type AccountSyncEntity, type AccountSyncEntityKind, type AccountSyncSnapshotKey } from "@cadence/core/resolvers/account-sync.resolver";
import { travelHabitSyncJson } from "@cadence/core/services/travel-habits";
import type { Json } from "@cadence/core/types/json";
import type { AccountSyncPortabilitySnapshot } from "./ports";

// Ticket 410 (design §5.7): TypeScript is the one place that composes a local value for
// anything that feeds the planner, a row hash or the local audit. The full path
// (`portabilityEntities`, from the store's import snapshot) and the delta path (one raw row per
// key, from `auth_sync_lookups` and `auth_read_sync_rows`) compose with these two functions.
// `account-sync.ts` re-exports them.

type TravelSettings = NonNullable<AccountSyncPortabilitySnapshot["travelSettings"]>;
type LocalProfile = Pick<AccountSyncPortabilitySnapshot["profile"], "timezone" | "created_at">;

/**
 * The profile entity: `profiles.timezone` with the travel settings and habits. No travel
 * settings: travel is off, every other field null, and `updated_at` is the profile's creation.
 */
export function localProfileEntity(profile: LocalProfile, travelSettings: TravelSettings | null | undefined): AccountSyncEntity {
  const travel = travelSettings ?? {
    enabled: false, baseLocationText: null, mode: null, navigationPreference: null,
    routingConsentAt: null, onboardingCompletedAt: null, updatedAt: profile.created_at,
  };
  return { kind: "profile", id: "profile", value: {
    timezone: profile.timezone,
    travel_enabled: travel.enabled,
    base_location_text: travel.baseLocationText,
    travel_mode: travel.mode,
    navigation_preference: travel.navigationPreference,
    routing_consent_at: travel.routingConsentAt,
    onboarding_completed_at: travel.onboardingCompletedAt,
    updated_at: travel.updatedAt,
    ...travelHabitSyncJson((travel as Partial<TravelSettings>).habits),
  } };
}

/**
 * One local row composed into its entity. `row` is the raw row the store returns for the key:
 * for the profile `{ profile, travelSettings }`, for every other kind the element the import
 * snapshot holds (Behaviors, schedules and slots are its graph members).
 */
export function localAccountSyncEntity(kind: AccountSyncEntityKind, row: unknown): AccountSyncEntity {
  if (kind === "profile") {
    if (!isRecord(row) || !isRecord(row.profile) || typeof row.profile.timezone !== "string") throw new Error("The local profile snapshot contains an invalid row.");
    const travel = row.travelSettings;
    if (travel !== null && travel !== undefined && !isRecord(travel)) throw new Error("The local profile snapshot contains an invalid row.");
    return localProfileEntity(row.profile as LocalProfile, (travel ?? null) as TravelSettings | null);
  }
  if (!isRecord(row) || typeof row.id !== "string") throw new Error(`The local ${kind} snapshot contains an invalid row.`);
  const value = kind === "category" ? { description: null, ...row }
    : kind === "note_shortcut_state" ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "user_id"))
    : row;
  return { kind, id: row.id, value: json(value) };
}

export function portabilityEntities(snapshot: AccountSyncPortabilitySnapshot): AccountSyncEntity[] {
  const entities: AccountSyncEntity[] = [localProfileEntity(snapshot.profile, snapshot.travelSettings)];
  add(entities, "category", snapshot.categories);
  for (const graph of snapshot.graphs) {
    add(entities, "behavior", [graph.behavior]);
    add(entities, "schedule", graph.schedules);
    add(entities, "schedule_slot", graph.slots);
  }
  // The snapshot key of each kind comes from the account sync contract; tsc fails when it is
  // not a key of the snapshot. The order is kept as it was, because the saved baseline JSON keeps it.
  // A required collection has no fallback: a snapshot without it stops the sync (add() throws)
  // instead of reading as empty. Only a collection that older snapshots lack reads as empty.
  for (const kind of REQUIRED_FLAT_KINDS) add(entities, kind, snapshot[accountSyncSnapshotKey(kind)]);
  for (const kind of OPTIONAL_FLAT_KINDS) add(entities, kind, snapshot[accountSyncSnapshotKey(kind)] ?? []);
  return entities;
}

// Every kind outside the profile and the Behavior graphs, split by whether the snapshot key is
// optional. tsc fails when a kind is missing, or when a kind sits in the wrong list.
type FlatKind = Exclude<AccountSyncEntity["kind"], "profile" | "category" | "behavior" | "schedule" | "schedule_slot">;
type FlatKindWithOptionalKey = {
  [K in FlatKind]: undefined extends AccountSyncPortabilitySnapshot[AccountSyncSnapshotKey<K>] ? K : never;
}[FlatKind];
const REQUIRED_FLAT_KINDS = [
  "definition_event", "configuration_event", "occurrence", "status_event", "time_session", "import_run", "mapping",
  "imported_note", "imported_intervention",
] as const satisfies readonly Exclude<FlatKind, FlatKindWithOptionalKey>[];
const OPTIONAL_FLAT_KINDS = [
  "reminder_delivery", "note_shortcut_state", "place_label_settings",
  "place_marker", "completion_place_label", "where_suggestion_dismissal", "day_note", "period",
  "behavior_source_link", "occurrence_source_match", "occurrence_move",
] as const satisfies readonly FlatKindWithOptionalKey[];
type UnlistedKind = Exclude<FlatKind, (typeof REQUIRED_FLAT_KINDS)[number] | (typeof OPTIONAL_FLAT_KINDS)[number]>;
export const everyKindReachesThePlanner: [UnlistedKind] extends [never] ? true : UnlistedKind = true;

function add(output: AccountSyncEntity[], kind: AccountSyncEntity["kind"], rows: readonly unknown[]) {
  for (const row of rows) output.push(localAccountSyncEntity(kind, row));
}

export function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
export function json(value: unknown): Json {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(json);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, json(item)]));
  throw new Error("The account snapshot contains a non-JSON value.");
}
