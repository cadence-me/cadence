import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
