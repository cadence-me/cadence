import { Temporal } from "@js-temporal/polyfill";
import type { BehaviorGraphRecord, BehaviorInput } from "@cadence/core/behavior-store";
import {
  applyBehaviorRunAction, createBehavior, createBehaviorGroup, setBehaviorActive, updateBehavior, type BehaviorRunAction,
} from "@cadence/core/services/behavior.service";
import { normalizeTimezoneInput, planProfileTimezoneChange } from "@cadence/core/services/settings.service";
import {
  resetOccurrenceTimeTracking, startOccurrenceTimeTracking, stopOccurrenceTimeTracking, type TimeTrackingDataStore,
} from "@cadence/core/services/time-tracking.service";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import { invalidateBehaviorData, invalidateProfileData } from "@/lib/cache/stable-user-data.cache";
import { updateProfileAndActiveBehaviorTimezonesWithConfigurationEvents } from "@/lib/db/behaviorConfigurationEvents.repo";
import { getBehaviorById, listUserBehaviors, type AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import {
  createRunningTimeSession, deleteTimeSessionsForOccurrence, listTimeSessionsForOccurrence, stopRunningTimeSession,
} from "@/lib/db/timeSessions.repo";
import {
  applyBehaviorRunActionForUser, createBehaviorForUser, createBehaviorGroupForUser, setBehaviorActiveForUser, updateBehaviorForUser,
} from "@/lib/services/behavior.service";
import {
  applyOccurrenceStatusTransition, ensureUserOccurrencesFresh, syncUserOccurrencesAndReminders, updateOccurrenceNote,
} from "@/lib/services/occurrence.service";
import { toTimeSession } from "@/lib/services/time-tracking.service";
import { createLocalBehaviorStore } from "../../../apps/desktop/src/local-behavior.service";
import { localCommand } from "../../../apps/desktop/src/local-store";
import { markLocalOccurrence, saveLocalOccurrenceNote, trackLocalOccurrence } from "../../../apps/desktop/src/local-occurrence.service";
import { updateLocalTimezone } from "../../../apps/desktop/src/local-settings.service";
import type { Mac, World } from "./world";

/**
 * What a person can do on one device. The Mac surface calls the same local services the
 * Mac's screens call; the web surface calls the hosted services behind the web's Server
 * Actions. Both take the simulated clock.
 */
export type SimOccurrence = {
  id: string; behavior_id: string; local_date: string; schedule_start_time: string | null;
  status: OccurrenceStatus; note: string | null; scheduled_for: string; behavior_schedule_slot_id: string | null;
};

export interface Surface {
  readonly name: string;
  readonly kind: "mac" | "web";
  profile(): Promise<{ id: string; timezone: string }>;
  behaviors(): Promise<BehaviorGraphRecord[]>;
  categories(): Promise<{ id: string; name: string }[]>;
  createBehavior(values: BehaviorInput): Promise<BehaviorGraphRecord>;
  createGroup(parent: BehaviorInput, subBehaviors: BehaviorInput[]): Promise<unknown>;
  updateBehavior(existing: BehaviorGraphRecord, values: BehaviorInput): Promise<unknown>;
  setActive(existing: BehaviorGraphRecord, active: boolean): Promise<unknown>;
  runAction(existing: BehaviorGraphRecord, action: BehaviorRunAction): Promise<unknown>;
  /** Open the Timeline: generated Occurrences are brought up to date. */
  open(): Promise<void>;
  occurrences(startLocalDate: string, endLocalDate: string): Promise<SimOccurrence[]>;
  mark(occurrence: SimOccurrence, next: OccurrenceStatus): Promise<unknown>;
  note(occurrence: SimOccurrence, note: string): Promise<unknown>;
  track(occurrence: SimOccurrence, operation: "start" | "stop" | "reset"): Promise<unknown>;
  setTimezone(timezone: string): Promise<unknown>;
}

export class MacSurface implements Surface {
  readonly kind = "mac" as const;
  constructor(private readonly world: World, readonly mac: Mac) {}
  get name() { return this.mac.name; }
  private get now() { return this.world.now; }
  private store() { this.world.use(this.mac); return createLocalBehaviorStore(this.mac.profileId, this.now); }
  private ids() { return { newId: () => crypto.randomUUID() }; }

  profile() { return this.world.profile(this.mac); }
  behaviors() { return this.store().listBehaviors!(); }
  async categories() { this.world.use(this.mac); return localCommand("readCategories", { profileId: this.mac.profileId }); }

  async createBehavior(values: BehaviorInput) {
    const profile = await this.profile();
    const created = await createBehavior(this.store(), { userId: profile.id, timezone: profile.timezone, values, recordedAt: this.now.toString(), ...this.ids() });
    await this.open();
    return created;
  }

  async createGroup(parent: BehaviorInput, subBehaviors: BehaviorInput[]) {
    const profile = await this.profile();
    const created = await createBehaviorGroup(this.store(), { parent, subBehaviors, userId: profile.id, timezone: profile.timezone, recordedAt: this.now.toString(), ...this.ids() });
    await this.open();
    return created;
  }

  async updateBehavior(existing: BehaviorGraphRecord, values: BehaviorInput) {
    const updated = await updateBehavior(this.store(), {
      behaviorId: existing.id, expectedUpdatedAt: existing.updated_at, values, recordedAt: this.now.toString(),
      newArchiveNoteId: crypto.randomUUID(), ...this.ids(),
    });
    await this.open();
    return updated;
  }

  async setActive(existing: BehaviorGraphRecord, active: boolean) {
    const updated = await setBehaviorActive(this.store(), {
      behaviorId: existing.id, active, expectedUpdatedAt: existing.updated_at, recordedAt: this.now.toString(), ...this.ids(),
      ...(active ? {} : { archiveNote: "", newArchiveNoteId: crypto.randomUUID() }),
    });
    await this.open();
    return updated;
  }

  async runAction(existing: BehaviorGraphRecord, action: BehaviorRunAction) {
    const updated = await applyBehaviorRunAction(this.store(), { behaviorId: existing.id, action, expectedUpdatedAt: existing.updated_at, recordedAt: this.now.toString() });
    await this.open();
    return updated;
  }

  open() { return this.world.refresh(this.mac); }

  async occurrences(startLocalDate: string, endLocalDate: string) {
    this.world.use(this.mac);
    return await localCommand("readOccurrences", { profileId: this.mac.profileId, startLocalDate, endLocalDate }) as SimOccurrence[];
  }

  mark(occurrence: SimOccurrence, next: OccurrenceStatus) {
    this.world.use(this.mac);
    return markLocalOccurrence(this.mac.profileId, { occurrenceId: occurrence.id, expectedStatus: occurrence.status, nextStatus: next }, this.now);
  }

  note(occurrence: SimOccurrence, note: string) {
    this.world.use(this.mac);
    return saveLocalOccurrenceNote(this.mac.profileId, { occurrenceId: occurrence.id, expectedNote: occurrence.note ?? "", note }, this.now);
  }

  track(occurrence: SimOccurrence, operation: "start" | "stop" | "reset") {
    this.world.use(this.mac);
    return trackLocalOccurrence(this.mac.profileId, occurrence.id, operation, this.now);
  }

  setTimezone(timezone: string) {
    this.world.use(this.mac);
    return updateLocalTimezone(timezone, this.now);
  }
}

export class WebSurface implements Surface {
  readonly kind = "web" as const;
  readonly name = "web";
  constructor(private readonly world: World) {}
  private get now() { return this.world.now; }
  private get userId() { return this.world.userId; }
  get client() { return this.world.web.client as unknown as AppSupabaseClient; }

  /** Each web request may land on another server instance, so no cached read survives a step. */
  private fresh() { invalidateBehaviorData(this.userId); invalidateProfileData(this.userId); }

  async profile() {
    const { data, error } = await this.client.from("profiles").select("id, timezone").eq("id", this.userId).single();
    if (error) throw error;
    return data;
  }

  behaviors() { return listUserBehaviors(this.client, this.userId) as Promise<BehaviorGraphRecord[]>; }

  async categories() {
    const { data, error } = await this.client.from("categories").select("id, name").eq("user_id", this.userId);
    if (error) throw error;
    return data;
  }

  createBehavior(values: BehaviorInput) { this.fresh(); return createBehaviorForUser(this.client, this.userId, values, this.now.toString()); }
  createGroup(parent: BehaviorInput, subBehaviors: BehaviorInput[]) {
    this.fresh();
    return createBehaviorGroupForUser(this.client, this.userId, { parent, subBehaviors }, this.now.toString());
  }
  updateBehavior(existing: BehaviorGraphRecord, values: BehaviorInput) {
    this.fresh();
    return updateBehaviorForUser(this.client, this.userId, { behaviorId: existing.id, values, expectedUpdatedAt: existing.updated_at }, this.now.toString());
  }
  setActive(existing: BehaviorGraphRecord, active: boolean) {
    this.fresh();
    return setBehaviorActiveForUser(this.client, this.userId, { behaviorId: existing.id, active, expectedUpdatedAt: existing.updated_at, ...(active ? {} : { archiveNote: "" }) }, this.now.toString());
  }
  runAction(existing: BehaviorGraphRecord, action: BehaviorRunAction) {
    this.fresh();
    return applyBehaviorRunActionForUser(this.client, this.userId, { behaviorId: existing.id, action, expectedUpdatedAt: existing.updated_at }, this.now.toString());
  }

  async open() {
    this.fresh();
    const [profile, behaviors] = await Promise.all([this.profile(), listUserBehaviors(this.client, this.userId)]);
    await ensureUserOccurrencesFresh(this.client, this.userId, { now: this.now, timezone: profile.timezone, behaviors });
  }

  /** The scheduled job: generation plus reminder planning for the account. */
  async planReminders() {
    this.fresh();
    const [profile, behaviors] = await Promise.all([this.profile(), listUserBehaviors(this.client, this.userId)]);
    await syncUserOccurrencesAndReminders(this.client, this.userId, { now: this.now, timezone: profile.timezone, behaviors });
  }

  async occurrences(startLocalDate: string, endLocalDate: string) {
    const { data, error } = await this.client.from("occurrences").select("*").eq("user_id", this.userId)
      .gte("local_date", startLocalDate).lte("local_date", endLocalDate);
    if (error) throw error;
    return data as unknown as SimOccurrence[];
  }

  mark(occurrence: SimOccurrence, next: OccurrenceStatus) {
    return applyOccurrenceStatusTransition(this.client, this.userId, { occurrenceId: occurrence.id, expectedStatus: occurrence.status, nextStatus: next, now: this.now });
  }

  note(occurrence: SimOccurrence, note: string) {
    return updateOccurrenceNote(this.client, this.userId, { occurrenceId: occurrence.id, expectedNote: occurrence.note ?? "", note });
  }

  track(occurrence: SimOccurrence, operation: "start" | "stop" | "reset") {
    const supabase = this.client, userId = this.userId;
    // The web's own store, as `lib/services/time-tracking.service.ts` builds it from the session.
    const store: TimeTrackingDataStore = {
      readOccurrence: (id) => getOccurrenceById(supabase, userId, id),
      readBehavior: (id) => getBehaviorById(supabase, userId, id),
      listSessions: async (occurrenceId) => (await listTimeSessionsForOccurrence(supabase, { userId, occurrenceId })).map(toTimeSession),
      async createRunningSession(input) {
        const session = await createRunningTimeSession(supabase, { user_id: userId, occurrence_id: input.occurrenceId, behavior_id: input.behaviorId, started_at: input.startedAt });
        return session ? toTimeSession(session) : null;
      },
      async stopRunningSession(input) {
        const session = await stopRunningTimeSession(supabase, { userId, ...input });
        return session ? toTimeSession(session) : null;
      },
      resetSessions: (occurrenceId) => deleteTimeSessionsForOccurrence(supabase, { userId, occurrenceId }),
    };
    if (operation === "start") return startOccurrenceTimeTracking(store, occurrence.id, this.now);
    if (operation === "stop") return stopOccurrenceTimeTracking(store, occurrence.id, this.now);
    return resetOccurrenceTimeTracking(store, occurrence.id);
  }

  /** The body of the web's Settings timezone action, with the session passed in. */
  async setTimezone(input: string) {
    // The Settings action canonicalizes the zone first (Asia/Kolkata is stored as Asia/Calcutta).
    const timezone = normalizeTimezoneInput(input);
    this.fresh();
    const profile = await this.profile();
    const active = (await listUserBehaviors(this.client, this.userId)).filter((behavior) => behavior.active);
    const effectiveAt = this.now.toString();
    await updateProfileAndActiveBehaviorTimezonesWithConfigurationEvents(this.client, {
      timezone, expectedProfileTimezone: profile.timezone,
      behaviorChanges: planProfileTimezoneChange(active as BehaviorGraphRecord[], timezone, effectiveAt),
    });
    this.fresh();
    const behaviors = await listUserBehaviors(this.client, this.userId);
    await syncUserOccurrencesAndReminders(this.client, this.userId, { behaviors, now: Temporal.Instant.from(effectiveAt), timezone });
  }
}
