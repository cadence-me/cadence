import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { readBoundedJson } from "../.agentic/security/input.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../scripts/security.mjs", import.meta.url));
let directory;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cadence-context-cli-"));
  writeFileSync(join(directory, "ssh"), `#!/bin/sh
cat > "$TEST_CAPTURE"
echo "$@" > "$TEST_CAPTURE.args"
case "$*" in
  *cadence-security-read) echo '{"version":1,"issues":[],"runs":[],"observations":[]}' ;;
  *cadence-security-record) echo '{"recorded":true,"revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}' ;;
  *) exit 255 ;;
esac
`, { mode: 0o700 });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function invoke(args, input) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8", input, cwd: directory,
    env: { PATH: directory + ":" + process.env.PATH, TEST_CAPTURE: join(directory, "request") },
  });
}

it("transports literal paths in the reader request and requires an explicit whole-history query", () => {
  expect(invoke(["context"]).status).not.toBe(0);
  const path = "app/example/[id]/route.ts";
  const result = invoke(["context", "--path", path, "--json"]);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).issues).toEqual([]);
  expect(JSON.parse(readFileSync(join(directory, "request")))).toEqual({ op: "context", paths: [path] });
  expect(readFileSync(join(directory, "request.args"), "utf8")).not.toContain(path);
  const args = readFileSync(join(directory, "request.args"), "utf8");
  for (const option of ["-oIdentitiesOnly=yes", "-oClearAllForwardings=yes", "-oControlPath=none", "-oStrictHostKeyChecking=yes"]) {
    expect(args).toContain(option);
  }
  expect(invoke(["context", "--all"]).stdout).toContain("No matching issue");
});

it("sends the input batch through the recorder identity and rejects invalid input", () => {
  const batch = { runs: [], observations: [] };
  const result = invoke(["record"], JSON.stringify(batch));
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).recorded).toBe(true);
  expect(JSON.parse(readFileSync(join(directory, "request")))).toEqual({ op: "record", batch });
  expect(readFileSync(join(directory, "request.args"), "utf8")).toContain("cadence-security-record");
  expect(invoke(["record"], "invalid").status).not.toBe(0);
});

it("diagnoses absent paths and rejects invalid requests before contacting the broker", () => {
  expect(invoke(["context", "--path", "AGENTS.md"]).stderr).toBe("");
  expect(invoke(["context", "--path", "old/deleted"]).stderr).toContain("Path absent");
  rmSync(join(directory, "request"));
  expect(invoke(["context", "--all", "--path", "AGENTS.md"]).status).toBe(1);
  expect(invoke(["context", "--path", "../outside"]).status).toBe(1);
  expect(invoke(["record"], '{"runs":[],"observations":[{}]}').stderr).toContain("audit.observations[0]");
  expect(invoke(["validate"], '{"version":1,"issues":[],"runs":[],"observations":[]}').status).toBe(0);
  expect(invoke(["validate"], '{}').status).toBe(1);
  expect(existsSync(join(directory, "request"))).toBe(false);
});

it("renders the decision and its source and distinguishes transport failures from broker refusals", () => {
  const run = { id: "a", source: "Review", revision: "a".repeat(40), scope: "Fixture", observedAt: "2026-01-01T00:00:00Z" };
  const history = { version: 1, issues: [{ id: "b", title: "Control", paths: ["fixture"], control: "Check input.",
    status: "deferred", authority: "owner", decision: "Revisit later.", references: ["Fixture file"] }], runs: [run],
    observations: [{ id: "c", issueId: "b", runId: "a", title: "Note", originalSeverity: "high",
      severity: "medium", verdict: "uncertain", evidence: "Fixture evidence", recommendation: "Review the boundary" }] };
  const stub = (body, code) => {
    writeFileSync(join(directory, "response"), body);
    writeFileSync(join(directory, "ssh"), `#!/bin/sh\ncat >/dev/null\ncat response\nexit ${code}\n`);
  };
  stub(JSON.stringify(history), 0);
  const human = invoke(["context", "--all"]).stdout;
  for (const value of ["Control [b, deferred]", "Decision: Revisit later.", "high → medium", "Fixture evidence", run.revision]) {
    expect(human).toContain(value);
  }
  stub("unparseable private text", 0);
  expect(invoke(["context", "--all"]).stderr.trim()).toBe("Invalid JSON response from the security broker.");
  stub("{}", 0);
  expect(invoke(["record"], '{"runs":[],"observations":[]}').stderr).toContain("Invalid recording acknowledgement");
  stub("", 255);
  expect(invoke(["context", "--all"]).stderr).toContain("Cannot reach cadence-security-read");
  stub("", 1);
  expect(invoke(["context", "--all"]).stderr).toContain("rejected the request");
});

it("closes an incomplete request when its input deadline expires", async () => {
  const input = new PassThrough();
  input.write("{");
  await expect(readBoundedJson(input, { timeoutMs: 25 })).rejects.toThrow("timed out");
  expect(input.destroyed).toBe(true);
});
