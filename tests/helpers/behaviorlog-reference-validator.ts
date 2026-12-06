import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const VALIDATOR = path.join(ROOT, "tests/fixtures/behaviorlog-reference/validate.mjs");
const WRAPPER = path.join(ROOT, "scripts/behaviorlog-conformance.mjs");

export type ValidatorResult = { status: number | null; stdout: string; stderr: string };

/**
 * Writes `files` to a temporary `*.behaviorlog` directory and runs the vendored upstream
 * reference validator on it in one Node process. `viaWrapper` runs
 * `scripts/behaviorlog-conformance.mjs` instead, which boots a second Node for the validator.
 */
export async function runReferenceValidator(
  files: ReadonlyArray<{ path: string; content: string }>,
  options: { viaWrapper?: boolean } = {},
): Promise<ValidatorResult> {
  const root = await mkdtemp(path.join(tmpdir(), "cadence-behaviorlog-"));
  const bundlePath = path.join(root, "cadence.behaviorlog");
  try {
    for (const file of files) {
      const target = path.join(bundlePath, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content, "utf8");
    }
    return await runNode([options.viaWrapper ? WRAPPER : VALIDATOR, bundlePath]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function runNode(args: string[]): Promise<ValidatorResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
