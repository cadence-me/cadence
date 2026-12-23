import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearUserReadCache,
  createUserReadCacheKey,
  invalidateUserReadCache,
  listUserReadCacheKeys,
  readUserReadThroughCache,
} from "../lib/cache/user-read-cache";

describe("user read-through cache", () => {
  beforeEach(() => {
    clearUserReadCache();
  });

  it("scopes cache keys by user id and bucket", () => {
    expect(createUserReadCacheKey({ userId: "user-one", bucket: "behavior_list" })).toBe("user-read:user-one:behavior_list:default");
    expect(createUserReadCacheKey({ userId: "user-two", bucket: "behavior_list", variant: ["8"] })).toBe("user-read:user-two:behavior_list:8");
  });

  it("reuses a cached value for the same user key", async () => {
    const load = vi.fn().mockResolvedValue([{ id: "behavior-1" }]);

    await expect(readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load })).resolves.toEqual([{ id: "behavior-1" }]);
    await expect(readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load })).resolves.toEqual([{ id: "behavior-1" }]);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not share values across users", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce([{ id: "user-one-behavior" }])
      .mockResolvedValueOnce([{ id: "user-two-behavior" }]);

    await readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load });
    await readUserReadThroughCache({ userId: "user-two", bucket: "behavior_list", load });

    expect(load).toHaveBeenCalledTimes(2);
    expect(listUserReadCacheKeys()).toEqual(["user-read:user-one:behavior_list:default", "user-read:user-two:behavior_list:default"]);
  });

  it("invalidates one user's selected buckets", async () => {
    const load = vi.fn().mockResolvedValue([]);

    await readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load });
    await readUserReadThroughCache({ userId: "user-one", bucket: "profile_timezone", load });
    await readUserReadThroughCache({ userId: "user-two", bucket: "behavior_list", load });

    invalidateUserReadCache("user-one", ["behavior_list"]);

    expect(listUserReadCacheKeys()).toEqual(["user-read:user-one:profile_timezone:default", "user-read:user-two:behavior_list:default"]);
  });

  it("does not restore a value loaded before invalidation", async () => {
    let finishLoad!: (value: Array<{ id: string }>) => void;
    const staleLoad = new Promise<Array<{ id: string }>>((resolve) => {
      finishLoad = resolve;
    });
    const firstRead = readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load: () => staleLoad });

    invalidateUserReadCache("user-one", ["behavior_list"]);
    finishLoad([{ id: "archived-behavior" }]);
    await firstRead;

    const freshLoad = vi.fn().mockResolvedValue([]);

    await expect(readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load: freshLoad })).resolves.toEqual([]);
    expect(freshLoad).toHaveBeenCalledOnce();
  });

  it("does not let a detached failed load evict a fresh post-clear entry (Ticket 433)", async () => {
    let rejectStale!: (error: Error) => void;
    const staleRead = readUserReadThroughCache({
      userId: "user-one",
      bucket: "behavior_list",
      load: () => new Promise<Array<{ id: string }>>((_resolve, reject) => { rejectStale = reject; }),
    });

    clearUserReadCache();

    const freshLoad = vi.fn().mockResolvedValue([{ id: "fresh-behavior" }]);
    await expect(readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load: freshLoad })).resolves.toEqual([{ id: "fresh-behavior" }]);

    rejectStale(new Error("stale failure"));
    await expect(staleRead).rejects.toThrow("stale failure");

    // The fresh entry must still be cached (no second load call).
    const hitCheck = vi.fn().mockResolvedValue([{ id: "should-not-run" }]);
    await expect(readUserReadThroughCache({ userId: "user-one", bucket: "behavior_list", load: hitCheck })).resolves.toEqual([{ id: "fresh-behavior" }]);
    expect(hitCheck).not.toHaveBeenCalled();
  });

  it("does not let a detached successful load prune live entries at capacity (Ticket 433)", async () => {
    let resolveStale!: (value: string) => void;
    const staleRead = readUserReadThroughCache({
      userId: "stale-user",
      bucket: "profile_timezone",
      load: () => new Promise<string>((resolve) => { resolveStale = resolve; }),
    });

    clearUserReadCache();

    // Fill the cache to MAX_CACHE_ENTRIES (250) with fresh entries.
    for (let index = 0; index < 250; index += 1) {
      await readUserReadThroughCache({
        userId: `live-user-${index}`,
        bucket: "profile_timezone",
        load: async () => "UTC",
      });
    }
    expect(listUserReadCacheKeys()).toHaveLength(250);

    resolveStale("America/New_York");
    await expect(staleRead).resolves.toBe("America/New_York");
    // Completing the detached slot must not prune any of the 250 live entries.
    expect(listUserReadCacheKeys()).toHaveLength(250);
  });
});
