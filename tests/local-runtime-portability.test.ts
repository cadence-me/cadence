import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { checkCorePortability } from "../scripts/check-core-portability.mjs";

// Ticket 408: `npm run core:check` also checks packages/local-runtime, which runs outside React
// and Tauri and takes time, timers, randomness and I/O from its ports.

function checkFixture(source: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-local-runtime-boundary-"));
  try {
    mkdirSync(path.join(directory, "src"));
    writeFileSync(path.join(directory, "src/index.ts"), source);
    writeFileSync(path.join(directory, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ES2024", lib: ["ES2024"], types: [], strict: true, module: "ESNext", moduleResolution: "Bundler", noEmit: true },
      include: ["src/**/*.ts"],
    }));
    return checkCorePortability(directory, "local-runtime");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the real local runtime passes", () => {
  const result = checkCorePortability("packages/local-runtime", "local-runtime");
  expect(result.message).toMatch(/passed for packages\/local-runtime/);
  expect(result.ok).toBe(true);
}, 30_000);

test("the local runtime refuses host imports, host globals and host randomness, and names the ports", () => {
  for (const [source, pattern] of [
    ['import { invoke } from "@tauri-apps/api/core"; export { invoke };', /forbidden local-runtime import @tauri-apps\/api\/core/],
    ['import { useState } from "react"; export { useState };', /forbidden local-runtime import react/],
    ['export * from "../../../lib/db/behaviors.repo";', /import escapes src/],
    ['export const later = (run: () => void) => setTimeout(run, 10);', /forbidden local-runtime global setTimeout/],
    ['export const id = () => crypto.randomUUID();', /forbidden local-runtime global crypto/],
    ['export const roll = () => Math.random();', /forbidden local-runtime call Math\.random/],
    ['export const now = Date.now();', /injected instant/],
    ['export const abort = () => new AbortController();', /forbidden local-runtime global AbortController/],
  ] as const) {
    const result = checkFixture(source);
    expect(result.ok, source).toBe(false);
    expect(result.message, source).toMatch(pattern);
  }
  expect(checkFixture('import { x } from "@tauri-apps/api/core"; export { x };').message).toMatch(/ports in packages\/local-runtime\/src\/ports\.ts/);
}, 60_000);

test("a property named like a host global is not a read of it", () => {
  const result = checkFixture("export type Ports = { crypto: { random(): number } };\nexport const pick = (ports: Ports) => ports.crypto.random();\nexport const { crypto: ids } = { crypto: 1 };");
  expect(result.message).toMatch(/passed/);
}, 30_000);
