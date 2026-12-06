/* eslint-disable @typescript-eslint/no-explicit-any */
import { Temporal } from "@js-temporal/polyfill";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";

let suite: any;

beforeAll(async () => {
  // @ts-expect-error The supervised load command is a plain Node ESM module.
  suite = await import("../scripts/load-test-read-suite.mjs");
});

describe("Ticket 064 supervised read suite", () => {
  it("leaves noncritical request failures to the declared ratio gate", () => {
    expect(suite.LOCUST_REQUEST_FAILURE_EXIT_CODE).toBe(0);
  });

  it("declares the full required sequence, ticketed durations, and heavy identities", () => {
    const plan = suite.buildReadSuitePlan("full");
    expect(plan).toMatchObject({ accountCount: 105, heavyCount: 5 });
    expect(plan.stages.map((stage: any) => stage.name)).toEqual([
      "smoke-1", "warm-1", "baseline-5", "baseline-10", "ramp-10",
      "ramp-25", "ramp-50", "ramp-100", "recovery-10", "heavy-5",
    ]);
    expect(
      plan.stages.filter((stage: any) => stage.name !== "heavy-5").every((stage: any) => stage.cohortFilter === null),
    ).toBe(true);
    expect(plan.stages.at(-1)).toMatchObject({ users: 5, cohortFilter: "heavy_schedule" });
    expect(Object.fromEntries(plan.stages.map((stage: any) => [stage.name, stage]))).toMatchObject({
      "smoke-1": { users: 1, spawnRate: 1, durationSeconds: 180 },
      "warm-1": { users: 1, spawnRate: 1, durationSeconds: 120 },
      "baseline-5": { users: 5, durationSeconds: 600 },
      "baseline-10": { users: 10, durationSeconds: 600 },
      "ramp-100": { users: 100, spawnRate: 10, durationSeconds: 240 },
      "recovery-10": { users: 10, durationSeconds: 300 },
    });
  });

  it("creates exact run IDs and rejects an anchor-date rollover", () => {
    expect(suite.createLoadRunId(new Date("2026-07-29T12:34:56.000Z"))).toMatch(/^20260729t123456z-[a-f0-9]{12}$/);
    const now = Temporal.Instant.from("2026-07-29T16:00:00Z");
    expect(() => suite.assertAnchorDate("2026-07-29", now)).not.toThrow();
    expect(() => suite.assertAnchorDate("2026-07-28", now)).toThrow(/crossed the fixture anchor/);
  });

  it("rejects undeclared suite names", () => {
    expect(() => suite.buildReadSuitePlan("unbounded")).toThrow(/smoke, baseline, ramp, or full/);
  });

  it("requires every normalized read workload name to run in timed traffic", () => {
    expect(suite.evaluateTimedRouteCoverage([])).toMatchObject({ passed: false });
    const requests_by_name = suite.REQUIRED_READ_REQUEST_NAMES.map((name: string) => ({ name, requests: 1 }));
    expect(suite.evaluateTimedRouteCoverage([{ metrics: { requests_by_name } }])).toMatchObject({
      passed: true,
      failures: [],
    });
  });

  it("rejects a path-like run ID before lifecycle or report work", async () => {
    await expect(suite.runReadSuite({ suite: "smoke", runId: "../../outside" })).rejects.toThrow(
      /CADENCE_LOAD_RUN_ID/,
    );
  });

  it("removes every unsafe retained artifact before reporting failure", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "cadence-load-report-test-"));
    const [safe, unsafeOne, unsafeTwo] = ["safe.csv", "unsafe-one.csv", "unsafe-two.html"].map((name) =>
      path.join(directory, name),
    );
    writeFileSync(safe, "aggregate-only");
    writeFileSync(unsafeOne, "private-cookie-value");
    writeFileSync(unsafeTwo, "also private-cookie-value");
    try {
      expect(() => suite.removeUnsafeArtifacts([unsafeOne, safe, unsafeTwo], ["private-cookie-value"])).toThrow(
        /retained private/,
      );
      expect([safe, unsafeOne, unsafeTwo].map((file) => existsSync(file))).toEqual([true, false, false]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reads owner markers from deflated BehaviorLog ZIP entries", () => {
    const content = Buffer.from('{"notes":"cadence-owner-read-assertion"}', "utf8");
    const compressed = deflateRawSync(content);
    const name = Buffer.from("behaviorlog.json", "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(name.length, 26);
    expect(suite.readZipTextForLoadAssertion(Buffer.concat([header, name, compressed]))).toContain(
      "cadence-owner-read-assertion",
    );
  });
});
