import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

function checkFixture(source: string, config: Record<string, unknown> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-core-boundary-"));
  try {
    mkdirSync(path.join(directory, "src"));
    writeFileSync(path.join(directory, "src/index.ts"), source);
    writeFileSync(path.join(directory, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2024", lib: ["ES2024"], types: [], strict: true,
        module: "ESNext", moduleResolution: "Bundler", noEmit: true, ...config,
      },
      include: ["src/**/*.ts"],
    }));
    const result = spawnSync(process.execPath, [
      "scripts/check-core-portability.mjs", "--core-root", directory,
    ], { encoding: "utf8" });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("core boundary accepts portable code but rejects runtime and ambient dependency escapes", () => {
  expect(checkFixture("export const normalize = (value: string) => value.trim();").status).toBe(0);
  for (const source of [
    'import { createHash } from "node:crypto"; export { createHash };',
    'export * from "../../../lib/db/behaviors.repo";',
    'export type Row = import("@supabase/supabase-js").User;',
    'export const load = () => import("@tauri-apps/api/core");',
    'export const load = (name: string) => import(name);',
    'export const env = (globalThis as any).process.env;',
  ]) {
    const result = checkFixture(source);
    expect(result.status, source).toBe(1);
    expect(result.output).toMatch(/core import|dynamic import|globalThis/i);
  }
  const browser = checkFixture('export const value = document.title;');
  expect(browser.status).toBe(1);
  expect(browser.output).toMatch(/document/);
  const weakened = checkFixture('export const value = document.title;', { lib: ["ES2024", "DOM"] });
  expect(weakened.status).toBe(1);
  expect(weakened.output).toMatch(/DOM/);
  const ambient = checkFixture('/// <reference lib="dom" />\nexport type Payload = FormData;');
  expect(ambient.status).toBe(1);
  expect(ambient.output).toMatch(/ambient/);
  const clock = checkFixture('export const now = Date.now();');
  expect(clock.status).toBe(1);
  expect(clock.output).toMatch(/injected instant/);
  // One failure for one clock read, not a second one from the Date rule.
  expect(clock.output.match(/index\.ts/g)).toHaveLength(1);
}, 20_000);

test("core rejects building or parsing a JavaScript Date and points at Temporal and the time helpers", () => {
  for (const [source, use] of [
    ['export const day = (value: string) => new Date(value);', "new Date(…)"],
    ['export const day = new Date("2026-01-31");', "new Date(…)"],
    ['export const day = new Date(2026, 0, 31);', "new Date(…)"],
    ['export const at = (value: string) => Date.parse(value);', "Date.parse(…)"],
    ['export const at = Date.UTC(2026, 0, 31);', "Date.UTC(…)"],
  ] as const) {
    const result = checkFixture(source);
    expect(result.status, source).toBe(1);
    expect(result.output, source).toContain(`index.ts:1 ${use}`);
    expect(result.output).toMatch(/Temporal\.PlainDate\.from/);
    expect(result.output).toMatch(/localDateAt\(instant, timezone\)/);
    expect(result.output).toMatch(/todayIn\(clock, timezone\)/);
  }
  // Type positions and Temporal are fine.
  const allowed = checkFixture('export type Stamp = Date;\nexport const isDate = (value: unknown): value is Date => value instanceof Date;');
  expect(allowed.output).toMatch(/core:check passed/);
  expect(allowed.status).toBe(0);
}, 30_000);

test("the real core passes, with its Date baseline exact", () => {
  const result = spawnSync(process.execPath, ["scripts/check-core-portability.mjs"], { encoding: "utf8" });
  expect(`${result.stdout}${result.stderr}`).toMatch(/core:check passed/);
  expect(result.status).toBe(0);
}, 30_000);
