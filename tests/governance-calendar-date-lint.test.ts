import { ESLint } from "eslint";
import { expect, test } from "vitest";

// The rule lives in eslint.config.mjs ("no-restricted-syntax"). It replaces the prose rule
// "Do not parse YYYY-MM-DD with JavaScript Date" for string literals; core:check covers
// every Date construction inside packages/core.
async function lint(source: string, filePath = "lib/ui/example.ts") {
  const eslint = new ESLint({ cwd: process.cwd() });
  const [result] = await eslint.lintText(source, { filePath });
  return result.messages.filter((message) => message.ruleId === "no-restricted-syntax");
}

test("a bare calendar date parsed with Date fails lint with the Temporal fix", async () => {
  const messages = await lint([
    'export const a = new Date("2026-01-31");',
    'export const b = Date.parse("2026-01-31");',
    "export const c = new Date(`2026-01-31`);",
  ].join("\n"));
  expect(messages.map((message) => message.line)).toEqual([1, 2, 3]);
  for (const message of messages) {
    expect(message.severity).toBe(2);
    expect(message.message).toContain("A calendar date has no instant");
    expect(message.message).toContain("Temporal.PlainDate.from");
  }
}, 60_000);

test("instants, variables and numeric dates stay allowed, and tests are excluded", async () => {
  expect(await lint([
    'export const a = new Date("2026-01-31T10:00:00Z");',
    'export const b = Date.parse("2026-01-31T00:00:00-05:00");',
    "export const c = (value: string) => new Date(value);",
    "export const d = new Date(2026, 0, 31);",
    'export const e = "2026-01-31";',
  ].join("\n"))).toEqual([]);
  expect(await lint('export const a = new Date("2026-01-31");', "tests/example.test.ts")).toEqual([]);
}, 60_000);
