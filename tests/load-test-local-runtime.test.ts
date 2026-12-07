import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { LocalResourceSample } from "../scripts/load-test-local-runtime.mjs";

const { spawnSyncMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: spawnSyncMock,
}));

const KB = 1024;
const EXITED = { status: 1, stdout: "" };
const STAGE_NAMES = ["ramp-10.html", "ramp-10_exceptions.csv", "ramp-10_failures.csv",
  "ramp-10_semantic-verifications.json", "ramp-10_stats.csv", "ramp-10_stats_history.csv"];
const temporaryDirectories: string[] = [];
const permissiveCeilings = {
  max_host_load_per_logical_cpu: Number.POSITIVE_INFINITY,
  min_available_memory_bytes: 0,
  max_app_rss_bytes: Number.POSITIVE_INFINITY,
  max_locust_rss_bytes: Number.POSITIVE_INFINITY,
};
let runtime: typeof import("../scripts/load-test-local-runtime.mjs");

beforeAll(async () => {
  runtime = await import("../scripts/load-test-local-runtime.mjs");
});

afterEach(() => {
  vi.useRealTimers();
  spawnSyncMock.mockReset();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type ProcessSample = string | { status: number | null; stdout: string };

function configureProcessRssSamples(samplesByPid: Record<number, ProcessSample[]>) {
  const queues = new Map(Object.entries(samplesByPid).map(([pid, samples]) => [Number(pid), [...samples]]));
  spawnSyncMock.mockImplementation((command: string, args: string[]) => {
    if (command === "vm_stat") return { status: 1, stdout: "", stderr: "" };
    if (command !== "ps") throw new Error(`Unexpected command: ${command}`);
    const pid = Number(args.at(-1));
    const sample = queues.get(pid)?.shift();
    if (sample === undefined) throw new Error(`Missing RSS sample for PID ${pid}.`);
    return typeof sample === "string" ? { status: 0, stdout: sample, stderr: "" } : { ...sample, stderr: "" };
  });
}

const processRssReadCount = () => spawnSyncMock.mock.calls.filter(([command]) => command === "ps").length;
const startMonitor = (options: Record<string, unknown> = {}) =>
  runtime.startLocalResourceMonitor({ appPid: 101, locustPid: 202, ceilings: permissiveCeilings, ...options });
const rss = (samples: LocalResourceSample[], key: string) => samples.map((sample) => sample[key]);

function expectMonotonicElapsedMilliseconds(samples: Array<{ elapsed_milliseconds: number }>) {
  for (let index = 1; index < samples.length; index += 1) {
    expect(samples[index].elapsed_milliseconds).toBeGreaterThanOrEqual(samples[index - 1].elapsed_milliseconds);
  }
}

describe("local process RSS monitoring", () => {
  it("retains positive samples and preserves final Locust RSS after expected exit", () => {
    configureProcessRssSamples({ 101: ["128", "192"], 202: ["256", EXITED] });
    const onBreach = vi.fn();
    const evidence = startMonitor({ locustRssRequiredDurationMilliseconds: 0, onBreach }).stop();
    expect(evidence).toMatchObject({
      samples: 2, max_app_rss_bytes: 192 * KB, max_locust_rss_bytes: 256 * KB,
      first_app_rss_bytes: 128 * KB, final_app_rss_bytes: 192 * KB,
      first_locust_rss_bytes: 256 * KB, final_locust_rss_bytes: 256 * KB, breaches: [],
    });
    expect(evidence.resource_samples).toHaveLength(evidence.samples);
    expect(rss(evidence.resource_samples, "app_rss_bytes")).toEqual([128 * KB, 192 * KB]);
    expect(rss(evidence.resource_samples, "locust_rss_bytes")).toEqual([256 * KB, null]);
    for (const sample of evidence.resource_samples) {
      expect(Object.keys(sample).sort()).toEqual([
        "app_rss_bytes", "available_memory_bytes", "elapsed_milliseconds",
        "host_load_1m", "host_load_per_logical_cpu", "locust_rss_bytes",
      ]);
      expect(sample.elapsed_milliseconds).toBeGreaterThanOrEqual(0);
      for (const key of ["host_load_1m", "host_load_per_logical_cpu", "available_memory_bytes"]) {
        expect(Number.isFinite(sample[key])).toBe(true);
      }
    }
    expectMonotonicElapsedMilliseconds(evidence.resource_samples);
    expect(Object.keys(evidence).sort()).toEqual([
      "breaches", "final_app_rss_bytes", "final_locust_rss_bytes", "first_app_rss_bytes",
      "first_locust_rss_bytes", "max_app_rss_bytes", "max_host_load_1m", "max_host_load_per_logical_cpu",
      "max_locust_rss_bytes", "min_available_memory_bytes", "resource_samples", "samples",
    ]);
    expect(onBreach).not.toHaveBeenCalled();
  });

  it.each([
    ["fails closed when Locust disappears before the declared duration between polls", false, 5_000,
      ["Locust RSS measurement"]],
    ["fails closed on a periodic Locust RSS failure without overwriting its last positive sample", true, 5_001,
      ["Locust RSS measurement"]],
    ["allows Locust to disappear at the declared duration while retaining its last positive sample", true, 5_000, []],
  ])("%s", (_label, periodic, requiredDuration, breaches) => {
    if (periodic) vi.useFakeTimers();
    const app = periodic ? ["128", "192", "224"] : ["128", "192"];
    configureProcessRssSamples({ 101: app, 202: ["256", ...app.slice(1).map(() => EXITED)] });
    const onBreach = vi.fn();
    const monitor = startMonitor({ locustRssRequiredDurationMilliseconds: requiredDuration, onBreach });
    if (periodic) vi.advanceTimersByTime(5_000);
    const evidence = monitor.stop();
    expect(evidence).toMatchObject({
      samples: app.length, max_locust_rss_bytes: 256 * KB,
      first_locust_rss_bytes: 256 * KB, final_locust_rss_bytes: 256 * KB, breaches,
    });
    expect(evidence.resource_samples).toHaveLength(evidence.samples);
    expect(evidence.resource_samples).toMatchObject(
      app.map((value, index) => ({ app_rss_bytes: Number(value) * KB, locust_rss_bytes: index ? null : 256 * KB })),
    );
    expectMonotonicElapsedMilliseconds(evidence.resource_samples);
    if (breaches.length) expect(onBreach).toHaveBeenCalled();
    else expect(onBreach).not.toHaveBeenCalled();
  });

  it("takes one final stop sample and stops periodic sampling", () => {
    vi.useFakeTimers();
    configureProcessRssSamples({ 101: ["128", "192", "224"], 202: ["256", "288", "320"] });
    const monitor = startMonitor();
    vi.advanceTimersByTime(5_000);
    const evidence = monitor.stop();
    const processReadsAfterStop = processRssReadCount();
    vi.advanceTimersByTime(15_000);
    expect(evidence.samples).toBe(3);
    expect(evidence.resource_samples).toHaveLength(3);
    expect(rss(evidence.resource_samples, "app_rss_bytes")).toEqual([128 * KB, 192 * KB, 224 * KB]);
    expect(rss(evidence.resource_samples, "locust_rss_bytes")).toEqual([256 * KB, 288 * KB, 320 * KB]);
    expectMonotonicElapsedMilliseconds(evidence.resource_samples);
    expect(processRssReadCount()).toBe(processReadsAfterStop);
  });

  it.each([
    ["failed ps command", EXITED],
    ["unparseable ps output", { status: 0, stdout: "unknown" }],
    ["zero RSS", { status: 0, stdout: "0" }],
    ["negative RSS", { status: 0, stdout: "-1" }],
    ["invalid process ID without invoking ps", null],
  ])("fails closed for %s instead of recording zero", (_label, failure) => {
    configureProcessRssSamples(failure ? { 101: [failure, failure], 202: ["256", "256"] } : { 202: ["256", "256"] });
    const onBreach = vi.fn();
    const evidence = startMonitor({ appPid: failure ? 101 : 0, onBreach }).stop();
    expect(evidence).toMatchObject({
      ...(failure ? { max_app_rss_bytes: 0 } : {}),
      first_app_rss_bytes: null, final_app_rss_bytes: null, breaches: ["app RSS measurement"],
    });
    expect(rss(evidence.resource_samples, "app_rss_bytes")).toEqual([null, null]);
    if (!failure) expect(processRssReadCount()).toBe(2);
    expect(onBreach).toHaveBeenCalled();
  });
});

describe("mutation-stage artifact inventory", () => {
  function createStageArtifacts(omittedName?: string) {
    const directory = mkdtempSync(path.join(tmpdir(), "cadence-mutation-artifacts-"));
    temporaryDirectories.push(directory);
    for (const name of STAGE_NAMES.filter((name) => name !== omittedName)) {
      writeFileSync(path.join(directory, name), "safe\n", { mode: 0o644 });
    }
    return path.join(directory, "ramp-10");
  }
  const sanitize = (prefix: string) =>
    runtime.sanitizeLocustStageArtifacts({ prefix, replacements: [], secretNeedles: [] });

  it("retains exactly six sanitized owner-only artifacts", () => {
    const artifacts: string[] = sanitize(createStageArtifacts());
    expect(artifacts.map((artifact) => path.basename(artifact)).sort()).toEqual(STAGE_NAMES);
    for (const artifact of artifacts) expect(statSync(artifact).mode & 0o777).toBe(0o600);
  });

  it("rejects a missing or extra prefix-matching artifact", () => {
    expect(() => sanitize(createStageArtifacts("ramp-10.html"))).toThrow(/exact mutation-stage artifact inventory/i);
    const extra = createStageArtifacts();
    writeFileSync(`${extra}_partial.csv`, "partial\n");
    expect(() => sanitize(extra)).toThrow(/exact mutation-stage artifact inventory/i);
  });
});
