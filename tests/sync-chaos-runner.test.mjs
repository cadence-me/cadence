import { describe, expect, it } from "vitest";
import { missingSeeds, parseArgs, seedList, summarize } from "../scripts/sync-chaos.mjs";

// The campaign runner for the sync chaos simulator (Ticket 395). The simulator itself needs
// a loopback Supabase stack; these checks need nothing.
describe("sync chaos runner", () => {
  it("reads ranges and single seeds, and refuses a value it cannot read", () => {
    expect(seedList("3,9,40-42")).toEqual([3, 9, 40, 41, 42]);
    expect(() => seedList("0-499/..")).toThrow("--seeds takes");
    expect(() => seedList("9-3")).toThrow("runs backwards");
    expect(() => parseArgs(["--seeds"])).toThrow("--seeds needs a value.");
    expect(() => parseArgs(["--out", "--shards", "2"])).toThrow("--out needs a value.");
    expect(() => parseArgs(["--shards", "0"])).toThrow("--shards must be a positive integer.");
    expect(parseArgs(["--seeds", "0-47", "--shards", "4"])).toMatchObject({ seeds: "0-47", seedsGiven: true, shards: 4, mode: "delta", out: ".local/sync-chaos/0-47" });
    expect(parseArgs(["--seeds", "0-3", "--mode", "both"])).toMatchObject({ mode: "both" });
    expect(parseArgs(["--seeds", "0-3", "--mode", "full"])).toMatchObject({ mode: "full" });
    expect(() => parseArgs(["--mode", "invalid"])).toThrow("--mode must be delta, full or both.");
  });

  it("names the seeds a crashed shard never wrote", () => {
    const rows = [{ seed: "chaos-0" }, { seed: "chaos-2" }];
    expect(missingSeeds("0-3", rows)).toEqual([1, 3]);
    expect(missingSeeds("0,2", rows)).toEqual([]);
  });

  it("groups violations by signature and keeps divergence apart", () => {
    const rows = [
      { seed: "chaos-1", violations: [{ invariant: "stall", signature: "s" }, { invariant: "divergence", signature: "d" }], anomalies: { a: 2 }, rounds: { "delta:current": 5, "full:working_set_large": 2 } },
      { seed: "chaos-2", violations: [{ invariant: "stall", signature: "s" }], anomalies: {}, rounds: { "delta:current": 3 } },
      { seed: "chaos-3", violations: [], anomalies: { a: 1 } },
    ];
    const lines = summarize(rows);
    expect(lines[0]).toBe("scenarios 3, converged 1, failing 2");
    expect(lines).toContain("   2 seeds  stall: s  [1,2]");
    expect(lines).toContain("== divergence: 1 seeds, 1 signatures");
    expect(lines).toContain("== rounds");
    expect(lines).toContain("     8  delta:current");
    expect(lines).toContain("     2  full:working_set_large");
    expect(lines).toContain("   2 seeds  a  [1,3]");
  });
});
