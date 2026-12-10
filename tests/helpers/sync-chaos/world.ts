import { Temporal } from "@js-temporal/polyfill";
import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";
import type { AccountSyncConflict, AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import {
  planAccountSync, portabilityEntities, synchronizeAccount, synchronizeReviewedAccount, type AccountSyncInputs,
} from "../../../apps/desktop/src/account/account-sync";
import { finishFirstAccountLink } from "../../../apps/desktop/src/account/first-link";
import { ensureLocalOccurrencesFresh } from "../../../apps/desktop/src/local-generation.service";
import { localCommand } from "../../../apps/desktop/src/local-store";
import type { SyncStatus } from "../../../apps/desktop/src/sync-engine";
import { HostedAccount, type HostedActor, type HostedConfig } from "./hosted";
import { MacStore } from "./mac-store";
import { createPrng, type Prng } from "./prng";
import { releaseTauriBridge, tauriBridge } from "./tauri-bridge";

/**
 * The world of one chaos scenario: one hosted account, two Macs with their own SQLite
 * stores, the web, and one simulated clock. Steps run one at a time; the clock moves
 * between them. The Mac's sync loop lives in React, so `sync` and `review` reproduce what
 * `product.tsx` does around `synchronizeAccount`: a conflict opens a review that blocks
 * further syncs, and a finished sync reloads the screen, which generates Occurrences.
 */
/** How a person answers a review: one side throughout, row by row at random, or keeping every row one side deleted. */
export type ReviewStrategy = "hosted" | "local" | "mixed" | "keep-hosted" | "keep-local";

export type TraceEntry = {
  step: number; at: string; actor: string; op: string;
  outcome: "ok" | "refused" | "error" | "skipped" | "fault";
  detail?: string;
};

export type MacName = "mac-a" | "mac-b";

export class Mac {
  profileId = "";
  linked = false;
  /** The open conflict review, as the app's `conflictReview` state. */
  review: { inputs: AccountSyncInputs; conflicts: readonly AccountSyncConflict[]; error?: string } | null = null;
  lastSync: SyncStatus | null = null;
  /** How the last review was answered. */
  lastReview: ReviewStrategy | null = null;
  /** A BehaviorLog backup this Mac exported earlier, kept for a later restore. */
  backup: Uint8Array | null = null;
  constructor(readonly name: MacName, readonly store: MacStore, readonly actor: HostedActor) {}
  get client() { return this.actor.client as unknown as SupabaseClient; }
}

export const errorMessage = (error: unknown): string => {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    const record = error as { message: string; code?: unknown; details?: unknown };
    return [record.message, record.code ? `[${String(record.code)}]` : "", typeof record.details === "string" ? record.details : ""].filter(Boolean).join(" ");
  }
  return String(error);
};

export class World {
  now: Temporal.Instant;
  readonly rng: Prng;
  readonly trace: TraceEntry[] = [];
  readonly macs: Mac[] = [];
  /** Every sync result that was not `current`, with whether a fault was armed for it. */
  readonly syncFailures: { mac: MacName; step: number; status: SyncStatus; faulted: boolean }[] = [];
  web!: HostedActor;
  account!: HostedAccount;
  step = 0;
  /** How many Behaviors the scenario has named, so titles stay unique. */
  titles = 0;
  private restoreUuid: (() => void) | null = null;

  private constructor(readonly seed: string, start: Temporal.Instant) {
    this.now = start;
    this.rng = createPrng(seed);
  }

  static async create(config: HostedConfig, seed: string, start: Temporal.Instant): Promise<World> {
    const world = new World(seed, start);
    const ids = world.rng.fork("uuid");
    const spy = vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => ids.uuid());
    world.restoreUuid = () => spy.mockRestore();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start.epochMilliseconds);
    world.account = await HostedAccount.create(config, seed);
    world.web = world.account.actor("web");
    for (const name of ["mac-a", "mac-b"] as const) {
      const mac = new Mac(name, new MacStore(name), world.account.actor(name));
      await mac.store.create();
      world.macs.push(mac);
    }
    return world;
  }

  get userId() { return this.account.userId; }
  mac(name: MacName) { return this.macs.find((mac) => mac.name === name)!; }

  advance(duration: Temporal.Duration | Temporal.DurationLike) {
    // An Instant takes no days: a simulated day is 24 hours. Read the fields through
    // Duration.from, because a Temporal.Duration keeps them in getters that a spread drops.
    const d = Temporal.Duration.from(duration);
    if (d.years || d.months || d.weeks) throw new Error("World.advance takes days and smaller units only.");
    this.now = this.now.add({ hours: d.days * 24 + d.hours, minutes: d.minutes, seconds: d.seconds, milliseconds: d.milliseconds, microseconds: d.microseconds, nanoseconds: d.nanoseconds });
    vi.setSystemTime(this.now.epochMilliseconds);
  }

  /** The real instant, for the one server rule that checks the database clock. */
  realNow() { return Temporal.Instant.fromEpochMilliseconds(vi.getRealSystemTime()); }

  use(mac: Mac) { tauriBridge.invoke = (command, args) => mac.store.invoke(command, args); }

  record(actor: string, op: string, outcome: TraceEntry["outcome"], detail?: string) {
    this.trace.push({ step: this.step, at: this.now.toString(), actor, op, outcome, ...(detail ? { detail: detail.slice(0, 600) } : {}) });
  }

  async profile(mac: Mac) {
    this.use(mac);
    return localCommand("readProfile", {});
  }

  /** Sign in on a Mac that holds no data of its own: the app hydrates it from the account. */
  async link(mac: Mac) {
    this.use(mac);
    const profile = await localCommand("readProfile", {});
    mac.profileId = profile.id;
    await tauriBridge.invoke("auth_record_account_metadata", { hostedUserId: this.userId, email: this.account.email, authenticatedAt: this.now.toString() });
    const result = await finishFirstAccountLink({ client: mac.client, profile, hostedUserId: this.userId, choice: "hydrate" });
    if (result.status !== "complete") throw new Error(`First link of ${mac.name} ended as ${result.status}.`);
    mac.linked = true;
    // The first screen load after linking can fail like any other; the link itself stands.
    try { await this.refresh(mac); } catch (error) { this.record(mac.name, "refresh-after-link", "error", errorMessage(error)); }
  }

  /** A screen load: the Mac brings its generated Occurrences up to date. */
  async refresh(mac: Mac) {
    this.use(mac);
    await ensureLocalOccurrencesFresh(await localCommand("readProfile", {}), this.now);
  }

  /** One sync attempt, as `syncAccount` in the app makes it. */
  async sync(mac: Mac, faulted = false): Promise<SyncStatus> {
    this.use(mac);
    let status: SyncStatus;
    if (mac.review) {
      status = { state: "conflict", count: mac.review.conflicts.length };
    } else {
      status = await synchronizeAccount(mac.profileId, mac.client, () => this.now.toString());
      if (status.state === "conflict") {
        try {
          const { inputs, plan } = await planAccountSync(mac.profileId, mac.client);
          mac.review = { inputs, conflicts: plan.conflicts };
        } catch (error) {
          status = { state: "failed", message: errorMessage(error) };
        }
      } else if (status.state === "current") {
        try { await this.refresh(mac); } catch (error) { this.record(mac.name, "refresh-after-sync", "error", errorMessage(error)); }
      }
    }
    mac.lastSync = status;
    if (status.state !== "current") this.syncFailures.push({ mac: mac.name, step: this.step, status, faulted });
    return status;
  }

  /**
   * The person answers every open conflict. The review lists each row with two radio
   * buttons, so one person may take one side throughout and another may mix them.
   */
  async resolveReview(mac: Mac, rng: Prng, side?: ReviewStrategy): Promise<SyncStatus | null> {
    const review = mac.review;
    if (!review) return null;
    this.use(mac);
    const strategy = side ?? rng.weighted<ReviewStrategy>([["hosted", 30], ["local", 30], ["mixed", 20], ["keep-hosted", 10], ["keep-local", 10]]);
    const decisions = review.conflicts.map((conflict) => {
      // "keep": wherever one side shows the row as Deleted, take the side that still holds it.
      const kept = conflict.local === null && conflict.hosted !== null ? "hosted" : conflict.hosted === null && conflict.local !== null ? "local" : null;
      const choice = strategy === "mixed" ? rng.pick(["hosted", "local"] as const)
        : strategy === "keep-hosted" ? kept ?? "hosted" : strategy === "keep-local" ? kept ?? "local" : strategy;
      return { kind: conflict.kind, id: conflict.id, choice };
    });
    const status = await synchronizeReviewedAccount(mac.profileId, mac.client, review.inputs, decisions, () => this.now.toString());
    mac.lastSync = status;
    mac.lastReview = strategy;
    if (status.state === "current") {
      mac.review = null;
      try { await this.refresh(mac); } catch (error) { this.record(mac.name, "refresh-after-review", "error", errorMessage(error)); }
    } else if (status.state === "failed") {
      mac.review = { ...review, error: status.message };
    }
    return status;
  }

  /** Quit and reopen the app: React state, including an open review, is gone. */
  async restart(mac: Mac) {
    await mac.store.crash();
    mac.review = null;
  }

  async macEntities(mac: Mac): Promise<AccountSyncEntity[]> {
    this.use(mac);
    return portabilityEntities(await localCommand("readImportSnapshot", { profileId: mac.profileId }));
  }

  async hostedEnvelope(): Promise<{ fingerprint: string; entities: AccountSyncEntity[] }> {
    const { data, error } = await this.web.client.rpc("read_account_sync_snapshot", { contract: 13 } as never);
    if (error) throw new Error(`Hosted snapshot read failed: ${errorMessage(error)}`);
    return data as unknown as { fingerprint: string; entities: AccountSyncEntity[] };
  }

  async destroy() {
    releaseTauriBridge();
    vi.useRealTimers();
    this.restoreUuid?.();
    for (const mac of this.macs) await mac.store.destroy().catch(() => undefined);
    await this.account?.destroy();
  }
}
