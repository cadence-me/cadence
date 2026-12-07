import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { encodeHistory, MAX_REQUEST_BYTES, readBoundedJson } from "../.agentic/security/input.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../scripts/security.mjs", import.meta.url));
const directories = [];

afterAll(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A directory whose `ssh` stub records the request and answers as each broker identity. */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "cadence-context-cli-"));
  directories.push(directory);
  writeFileSync(join(directory, "ssh"), `#!/bin/sh
cat > "$TEST_CAPTURE"
echo "$@" > "$TEST_CAPTURE.args"
case "$*" in
  *cadence-security-read) echo '{"version":1,"issues":[],"runs":[],"observations":[]}' ;;
  *cadence-security-record) echo '{"recorded":true,"revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}' ;;
  *) exit 255 ;;
esac
`, { mode: 0o700 });
  const invoke = (args, input) => new Promise((resolve) => {
    const child = execFile(process.execPath, [cli, ...args], {
      encoding: "utf8", cwd: directory,
      env: { PATH: directory + ":" + process.env.PATH, TEST_CAPTURE: join(directory, "request") },
    }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
  return { directory, invoke };
}

it.concurrent("transports literal paths in the reader request and requires an explicit whole-history query", async () => {
  const { directory, invoke } = fixture();
  expect((await invoke(["context"])).status).not.toBe(0);
  const path = "app/example/[id]/route.ts";
  const result = await invoke(["context", "--path", path, "--json"]);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).issues).toEqual([]);
  expect(JSON.parse(readFileSync(join(directory, "request")))).toEqual({ op: "context", paths: [path] });
  expect(readFileSync(join(directory, "request.args"), "utf8")).not.toContain(path);
  const args = readFileSync(join(directory, "request.args"), "utf8");
  for (const option of ["-oIdentitiesOnly=yes", "-oClearAllForwardings=yes", "-oControlPath=none", "-oStrictHostKeyChecking=yes"]) {
    expect(args).toContain(option);
  }
  expect((await invoke(["context", "--all"])).stdout).toContain("No matching issue");
});

it.concurrent("sends the input batch through the recorder identity and rejects invalid input", async () => {
  const { directory, invoke } = fixture();
  const batch = { runs: [], observations: [] };
  const result = await invoke(["record"], JSON.stringify(batch));
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).recorded).toBe(true);
  expect(JSON.parse(readFileSync(join(directory, "request")))).toEqual({ op: "record", batch });
  expect(readFileSync(join(directory, "request.args"), "utf8")).toContain("cadence-security-record");
  expect((await invoke(["record"], "invalid")).status).not.toBe(0);
});

it.concurrent("diagnoses absent paths and rejects invalid requests before contacting the broker", async () => {
  const { directory, invoke } = fixture();
  expect((await invoke(["context", "--path", "AGENTS.md"])).stderr).toBe("");
  expect((await invoke(["context", "--path", "old/deleted"])).stderr).toContain("Path absent");
  rmSync(join(directory, "request"));
  expect((await invoke(["context", "--all", "--path", "AGENTS.md"])).status).toBe(1);
  expect((await invoke(["context", "--path", "../outside"])).status).toBe(1);
  expect((await invoke(["record"], '{"runs":[],"observations":[{}]}')).stderr).toContain("audit.observations[0]");
  expect((await invoke(["validate"], '{"version":1,"issues":[],"runs":[],"observations":[]}')).status).toBe(0);
  expect((await invoke(["validate"], '{}')).status).toBe(1);
  expect(existsSync(join(directory, "request"))).toBe(false);
});

it.concurrent("renders the decision and its source and distinguishes transport failures from broker refusals", async () => {
  const { directory, invoke } = fixture();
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
  const human = (await invoke(["context", "--all"])).stdout;
  for (const value of ["Control [b, deferred]", "Decision: Revisit later.", "high → medium", "Fixture evidence", run.revision]) {
    expect(human).toContain(value);
  }
  stub("unparseable private text", 0);
  expect((await invoke(["context", "--all"])).stderr.trim()).toBe("Invalid JSON response from the security broker.");
  stub("{}", 0);
  expect((await invoke(["record"], '{"runs":[],"observations":[]}')).stderr).toContain("Invalid recording acknowledgement");
  stub("", 255);
  expect((await invoke(["context", "--all"])).stderr).toContain("Cannot reach cadence-security-read");
  stub("", 1);
  expect((await invoke(["context", "--all"])).stderr).toContain("rejected the request");
});

it("closes an incomplete request when its input deadline expires", async () => {
  const input = new PassThrough();
  input.write("{");
  await expect(readBoundedJson(input, { timeoutMs: 25 })).rejects.toThrow("timed out");
  expect(input.destroyed).toBe(true);
});

it("uses compact UTF-8 only when indentation would exhaust the remaining history space", () => {
  const history = { version: 1, issues: ["é"], runs: [], observations: [] };
  const compact = JSON.stringify(history);
  const bytes = Buffer.byteLength(compact);
  expect(encodeHistory(history)).toBe(JSON.stringify(history, null, 2) + "\n");
  expect(encodeHistory(history, bytes)).toBe(compact);
  expect(encodeHistory(history, bytes - 1)).toBeNull();
});

it.concurrent("rejects a valid batch whose request envelope would exceed the byte limit before SSH", async () => {
  const { directory, invoke } = fixture();
  const row = { id: "a", runId: "b", issueId: "c", title: "Note", originalSeverity: "low", severity: "low",
    verdict: "uncertain", evidence: "e".repeat(4096), recommendation: "r".repeat(4096) };
  const observations = Array.from({ length: 125 }, (_, i) => ({ ...row, id: "row" + i }));
  const batch = { runs: [], observations };
  const remaining = MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(batch));
  // Use two variable-length fields in the final observation to fill the input exactly.
  const last = { ...row, id: "last", evidence: "e", recommendation: "r" };
  const padding = remaining - Buffer.byteLength(JSON.stringify(last)) - 1;
  expect(padding).toBeGreaterThanOrEqual(0);
  expect(padding).toBeLessThanOrEqual(8190);
  last.evidence += "e".repeat(Math.min(4095, padding));
  last.recommendation += "r".repeat(Math.max(0, padding - 4095));
  observations.push(last);
  const input = JSON.stringify(batch);
  expect(Buffer.byteLength(input)).toBe(MAX_REQUEST_BYTES);
  expect((await invoke(["record"], input)).stderr).toContain("including its envelope");
  expect(existsSync(join(directory, "request"))).toBe(false);
});
