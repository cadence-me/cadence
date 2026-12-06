/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];
let finalization: any;

beforeAll(async () => {
  // @ts-expect-error The mutation suite is a plain Node ESM module.
  finalization = await import("../scripts/load-test-mutation-suite.mjs");
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createTemporaryDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-mutation-finalization-"));
  temporaryDirectories.push(directory);
  return directory;
}

function createArtifactFixture() {
  const reportDirectory = createTemporaryDirectory();
  const stage = "ramp-10";
  const artifacts: Record<string, string> = {};
  for (const suffix of [".html", "_exceptions.csv", "_failures.csv", "_semantic-verifications.json",
    "_stats.csv", "_stats_history.csv"]) {
    const name = `${stage}${suffix}`;
    writeFileSync(path.join(reportDirectory, name), `${name}\n`);
    artifacts[name] = createHash("sha256").update(`${name}\n`).digest("hex");
  }
  return { reportDirectory, declaredStages: [{ name: stage }], stageResults: [{ stage, artifacts }] };
}

describe("mutation-suite finalization", () => {
  it("atomically replaces owner-only aggregate JSON", () => {
    const directory = createTemporaryDirectory();
    const outputPath = path.join(directory, "summary.json");
    finalization.writeAggregateJson(outputPath, { status: "first" });
    finalization.writeAggregateJson(outputPath, { status: "passed" });
    expect(JSON.parse(readFileSync(outputPath, "utf8"))).toEqual({ status: "passed" });
    expect(statSync(outputPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("accepts only exact six-artifact inventories with matching digests", () => {
    const fixture = createArtifactFixture();
    expect(finalization.inspectMutationStageArtifacts(fixture)).toEqual({
      artifactInspection: {
        status: "passed", completed_stage_count: 1, expected_stage_artifact_count: 6,
        retained_stage_artifact_count: 6, orphan_stage_artifact_count: 0,
      },
      failures: [],
    });
    writeFileSync(path.join(fixture.reportDirectory, "ramp-10_stats.csv"), "tampered\n");
    expect(finalization.inspectMutationStageArtifacts(fixture)).toMatchObject({
      artifactInspection: { status: "failed" },
      failures: [expect.stringMatching(/recorded SHA-256 digest/i)],
    });
  });

  it.each([
    ["orphan stage-prefixed files before a pass sentinel", "ramp-10_partial.csv"],
    ["Locust-shaped artifacts with an undeclared stage prefix", "rogue_stats.csv"],
  ])("rejects %s", (_label, orphan) => {
    const fixture = createArtifactFixture();
    writeFileSync(path.join(fixture.reportDirectory, orphan), "partial\n");
    expect(finalization.inspectMutationStageArtifacts(fixture)).toMatchObject({
      artifactInspection: {
        status: "failed", expected_stage_artifact_count: 6,
        retained_stage_artifact_count: 7, orphan_stage_artifact_count: 1,
      },
      failures: [
        expect.stringMatching(/retained stage-artifact count/i),
        expect.stringMatching(/orphan stage-prefixed artifacts/i),
      ],
    });
  });

  it("keeps the app alive while stopping load and auxiliary children", () => {
    const child = (exitCode: number | null = null) => {
      const received: string[] = [];
      return { exitCode, received, kill: (signal: string) => received.push(signal) };
    };
    const [app, locust, auxiliary, exited] = [child(), child(), child(), child(0)];
    const controller = new AbortController();
    finalization.stopMutationChildrenForSignal({
      lifecycleController: controller, locust, app, children: new Set([app, locust, auxiliary, exited]),
    });
    expect(controller.signal.aborted).toBe(true);
    expect([locust, app, auxiliary, exited].map((stub) => stub.received)).toEqual([["SIGINT"], [], ["SIGTERM"], []]);
  });
});
