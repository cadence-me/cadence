import { Temporal } from "@js-temporal/polyfill";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import type { SyncStatus } from "../../../apps/desktop/src/sync-engine";
import type { HostedConfig } from "./hosted";
import type { Violation } from "./invariants";
import { MacSurface, WebSurface } from "./surfaces";
import { World, type Mac, type SyncMode } from "./world";

/**
 * A hand-written scenario over the same world the chaos runs use: two linked Macs and
 * the web on one account, with each step spelled out. The standalone repros of the bugs
 * the chaos runs found are written with this.
 */
export type Script = {
  world: World;
  macA: Mac; macB: Mac;
  a: MacSurface; b: MacSurface; web: WebSurface;
  /** Moves the simulated clock forward. */
  wait(duration: Temporal.DurationLike): void;
  /** One sync attempt on a Mac, as the app makes it. */
  sync(mac: Mac): Promise<SyncStatus>;
  /** Asserts Ticket 410's I1 (row hash) and I2 (same) invariants for a linked Mac. */
  checkDeltaInvariants(mac: Mac): Promise<Violation[]>;
};

export function configuredSyncMode(): SyncMode {
  return process.env.CADENCE_SYNC_CHAOS_MODE === "full" ? "full" : "delta";
}

export async function withScript<T>(
  config: HostedConfig,
  label: string,
  start: string,
  run: (script: Script) => Promise<T>,
  mode: SyncMode = configuredSyncMode(),
): Promise<T> {
  const world = await World.create(config, label, Temporal.Instant.from(start), mode);
  try {
    const [macA, macB] = world.macs as [Mac, Mac];
    await world.link(macA);
    await world.link(macB);
    return await run({
      world, macA, macB, a: new MacSurface(world, macA), b: new MacSurface(world, macB), web: new WebSurface(world),
      wait: (duration) => world.advance(duration),
      sync: (mac) => world.sync(mac),
      checkDeltaInvariants: (mac) => world.checkDeltaInvariants(mac),
    });
  } finally {
    await world.destroy();
  }
}

/** A daily Behavior at the given times. */
export function dailyBehavior(title: string, times: readonly string[], extra: Partial<BehaviorInput> = {}): BehaviorInput {
  return {
    title, description: null, categoryId: null, recurrenceRule: { frequency: "daily", interval: 1 }, scheduledTime: times[0]!,
    schedules: [{ recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0,
      timeEntries: times.map((startTime, sortOrder) => ({ kind: "exact" as const, preset: null, startTime, endTime: null, sortOrder })) }],
    browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true, ...extra,
  };
}
