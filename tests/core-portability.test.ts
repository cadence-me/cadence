import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { checkCorePortability } from "../scripts/check-core-portability.mjs";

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
    const { ok, message } = checkCorePortability(directory);
    return { status: ok ? 0 : 1, output: message };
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
}, 15_000);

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
}, 15_000);

test("core rejects comparisons, case folding and Intl formatters that read the host locale (Ticket 401)", () => {
  for (const [source, use] of [
    ['export const order = (a: string, b: string) => a.localeCompare(b);', "localeCompare(…) without a locale"],
    ['export const order = (a: string, b: string) => a.localeCompare(b, undefined);', "localeCompare(…) without a locale"],
    ['export const key = (a: string) => a.toLocaleLowerCase();', "toLocaleLowerCase(…) without a locale"],
    ['export const key = (a: string) => a.toLocaleUpperCase();', "toLocaleUpperCase(…) without a locale"],
    ['export const label = (n: number) => n.toLocaleString();', "toLocaleString(…) without a locale"],
    ['export const order = new Intl.Collator();', "Intl.Collator(…) without a locale"],
    ['export const format = new Intl.DateTimeFormat(undefined, { hour: "numeric" });', "Intl.DateTimeFormat(…) without a locale"],
  ] as const) {
    const result = checkFixture(source);
    expect(result.status, source).toBe(1);
    expect(result.output).toContain(use);
    expect(result.output).toContain("packages/core/src/text-order.ts");
  }
  for (const source of [
    'export const order = (a: string, b: string) => a.localeCompare(b, "en-US");',
    'export const key = (a: string) => a.toLocaleLowerCase("en-US");',
    'export const label = (n: number) => n.toLocaleString("en-US");',
    'export const order = new Intl.Collator("en-US");',
    'export const zones = Intl.DateTimeFormat.supportedLocalesOf(["en-US"]);',
    'export const key = (a: string) => a.toLowerCase();',
  ]) {
    expect(checkFixture(source).status, source).toBe(0);
  }
}, 30_000);
