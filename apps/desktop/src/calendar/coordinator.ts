import type { ExternalEventSnapshotV1 } from "@cadence/core/types/external-event";
import { validateExternalEventSnapshot } from "@cadence/core/services/external-event-validation";
import { assertSnapshotMatches, type CalendarCacheRequest, DesktopCalendarCache } from "./cache";
import type { DesktopCalendarBroker } from "./google-calendar";

export type CalendarRefreshTrigger = "open" | "resume" | "visible" | "manual";
export type CalendarSnapshotResult = Readonly<{
  snapshot: ExternalEventSnapshotV1 | null;
  source: "network" | "cache" | "none";
  stale: boolean;
  refreshError: string | null;
}>;

type CalendarCacheOperations = Pick<DesktopCalendarCache, "read" | "begin" | "replace" | "clear">;
type RunningCalendarRefresh = {
  promise: Promise<CalendarSnapshotResult>;
  forceNetwork: boolean;
  upgradable: boolean;
};

const REFRESH_INTERVAL_MS = 15 * 60_000;

export class DesktopCalendarCoordinator {
  private readonly running = new Map<string, RunningCalendarRefresh>();
  private epoch = 0;
  constructor(private readonly broker: Pick<DesktopCalendarBroker, "events">, private readonly cache: CalendarCacheOperations = new DesktopCalendarCache()) {}

  async read(request: CalendarCacheRequest, now = Date.now()): Promise<CalendarSnapshotResult> {
    const epoch = this.epoch;
    let snapshot: ExternalEventSnapshotV1 | null;
    try {
      snapshot = await this.cache.read(request);
    } catch (error) {
      if (epoch !== this.epoch) return cleared();
      throw error;
    }
    if (epoch !== this.epoch) return cleared();
    return snapshot ? { snapshot, source: "cache", stale: isStale(snapshot, now), refreshError: null }
      : { snapshot: null, source: "none", stale: true, refreshError: null };
  }

  refresh(request: CalendarCacheRequest, trigger: CalendarRefreshTrigger, now = Date.now()): Promise<CalendarSnapshotResult> {
    const key = JSON.stringify(request);
    const wantsNetwork = trigger === "manual";
    const existing = this.running.get(key);
    if (existing) {
      if (!wantsNetwork || existing.forceNetwork) return existing.promise;
      if (existing.upgradable) {
        // Ticket 432: upgrade the in-flight cache-read refresh in place so it hits the network
        // without launching a competing native `calendar_cache_begin`.
        existing.forceNetwork = true;
        return existing.promise;
      }
    }
    const epoch = this.epoch;
    const entry: RunningCalendarRefresh = { promise: null!, forceNetwork: wantsNetwork, upgradable: true };
    entry.promise = this.runRefresh(key, request, trigger, now, epoch, entry).finally(() => {
      if (this.running.get(key) === entry) this.running.delete(key);
    });
    this.running.set(key, entry);
    return entry.promise;
  }

  clear(): Promise<void> {
    this.epoch += 1;
    this.running.clear();
    return this.cache.clear();
  }

  private async runRefresh(key: string, request: CalendarCacheRequest, trigger: CalendarRefreshTrigger, now: number, epoch: number, entry: RunningCalendarRefresh): Promise<CalendarSnapshotResult> {
    let cached: ExternalEventSnapshotV1 | null;
    try {
      cached = await this.cache.read(request);
    } catch (error) {
      if (epoch !== this.epoch) return cleared();
      throw error;
    }
    if (epoch !== this.epoch) return cleared();
    if (!entry.forceNetwork && !shouldRefresh(cached, trigger, now)) {
      entry.upgradable = false;
      if (this.running.get(key) === entry) this.running.delete(key);
      return { snapshot: cached, source: cached ? "cache" : "none", stale: false, refreshError: null };
    }
    entry.forceNetwork = true;
    entry.upgradable = false;
    const requestId = crypto.randomUUID();
    try {
      await this.cache.begin(request, requestId);
      if (epoch !== this.epoch) return cleared();
      const snapshot = validateExternalEventSnapshot(await this.broker.events(request));
      if (epoch !== this.epoch) return cleared();
      assertSnapshotMatches(snapshot, request);
      if (snapshot.completeness !== "complete") {
        return { snapshot: cached ?? snapshot, source: cached ? "cache" : "network", stale: true, refreshError: "incomplete_pagination" };
      }
      await this.cache.replace(request, requestId, snapshot);
      if (epoch !== this.epoch) return cleared();
      return { snapshot, source: "network", stale: false, refreshError: null };
    } catch (error) {
      if (epoch !== this.epoch) return cleared();
      return { snapshot: cached, source: cached ? "cache" : "none", stale: true, refreshError: errorCode(error) };
    }
  }
}

function cleared(): CalendarSnapshotResult {
  return { snapshot: null, source: "none", stale: true, refreshError: "cleared" };
}

export function shouldRefresh(snapshot: ExternalEventSnapshotV1 | null, trigger: CalendarRefreshTrigger, now: number): boolean {
  if (trigger === "manual" || !snapshot) return true;
  if (snapshot.freshness.state !== "current") return true;
  const fetched = Date.parse(snapshot.fetchedAt);
  return !Number.isFinite(fetched) || now - fetched >= REFRESH_INTERVAL_MS || now < fetched;
}

function isStale(snapshot: ExternalEventSnapshotV1, now: number): boolean {
  return snapshot.freshness.state !== "current" || shouldRefresh(snapshot, "visible", now);
}

function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code
    : error instanceof Error ? error.message : "provider_unavailable";
}
