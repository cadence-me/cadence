import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

// The Vite that `npm exec -- vite` resolves from apps/desktop, run without npm's startup cost.
const vite = path.join(path.dirname(createRequire(path.resolve("apps/desktop/package.json")).resolve("vite/package.json")), "bin", "vite.js");

describe("desktop Vite public auth configuration", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-desktop-vite-auth-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("embeds direct public values and leaves an unconfigured production build disabled", async () => {
    const url = "https://synthetic-release.supabase.co";
    const key = "sb_publishable_synthetic_release";
    // The two builds write separate directories, so they run at the same time.
    // Vite 8.4.2+ refuses a second build of the same project unless it passes --bypass-lock.
    const [configured, unconfigured] = await Promise.all([
      build(path.join(directory, "configured"), { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key }),
      build(path.join(directory, "unconfigured"), {}),
    ]);
    expect(configured).toContain(url);
    expect(configured).toContain(key);

    expect(unconfigured).not.toContain(url);
    expect(unconfigured).not.toContain(key);
    expect(unconfigured).toContain("This version of Cadence cannot sign in to an account.");
  }, 30_000);
});

function build(outDir: string, publicEnv: Record<string, string>): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("VITE_SUPABASE_")) delete env[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir", "--bypass-lock"], {
      cwd: "apps/desktop", env: { ...env, ...publicEnv }, timeout: 60_000,
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (status) => {
      if (status !== 0) return reject(new Error(output));
      resolve(readdirSync(path.join(outDir, "assets")).filter((file) => file.endsWith(".js"))
        .map((file) => readFileSync(path.join(outDir, "assets", file), "utf8")).join("\n"));
    });
  });
}
