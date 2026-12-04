import path from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import {
  checkRepository,
  findBoundaryViolations,
  formatReport,
  readModule,
  unknownViteAliases,
} from "../scripts/check-shared-components.mjs";

const ROOT = "/repo";
const OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  baseUrl: `${ROOT}/apps/desktop`,
  paths: { "@/*": ["../../*"] },
};

function check(files: Record<string, string>, baseline = new Map<string, string>()) {
  const absolute = new Map(Object.entries(files).map(([file, text]) => [`${ROOT}/${file}`, text]));
  return findBoundaryViolations({
    root: ROOT,
    entries: [`${ROOT}/apps/desktop/src/main.tsx`],
    compilerOptions: OPTIONS,
    host: {
      fileExists: (file: string) => absolute.has(file),
      readFile: (file: string) => absolute.get(file),
    },
    baseline,
  });
}

const main = 'import { Screen } from "./screen";\nexport const app = Screen;';
const screen = 'import { Row } from "@/components/Row";\nexport const Screen = Row;';

test("a clean graph passes and lists the shared files the Mac compiles", () => {
  const result = check({
    "apps/desktop/src/main.tsx": main,
    "apps/desktop/src/screen.tsx": screen,
    "components/Row.tsx": 'import { label } from "../lib/ui/label";\nexport const Row = label;',
    "lib/ui/label.ts": 'export const label = "x";',
    "components/Unused.tsx": 'import Link from "next/link";\nexport const Unused = Link;',
  });
  expect(result.violations).toEqual([]);
  expect(result.sharedFiles.sort()).toEqual(["components/Row.tsx", "lib/ui/label.ts"]);
  expect(formatReport(result)).toBe("");
});

test("a Next.js import in a shared component fails with the import chain and the fix", () => {
  const result = check({
    "apps/desktop/src/main.tsx": main,
    "apps/desktop/src/screen.tsx": screen,
    "components/Row.tsx": 'import { Inner } from "./Inner";\nexport const Row = Inner;',
    "components/Inner.tsx": '"use client";\nimport { useRouter } from "next/navigation";\nexport const Inner = useRouter;',
  });
  expect(result.violations).toEqual([{
    file: "components/Inner.tsx",
    line: 2,
    specifier: "next/navigation",
    reason: "imports Next.js",
    chain: ["apps/desktop/src/main.tsx", "apps/desktop/src/screen.tsx", "components/Row.tsx", "components/Inner.tsx"],
  }]);
  const report = formatReport(result);
  expect(report).toContain("components/Inner.tsx:2 imports Next.js (\"next/navigation\")");
  expect(report).toContain("apps/desktop/src/main.tsx");
  expect(report).toContain("RuntimeLink and useRefresh from @cadence/ui/runtime");
  expect(report).toContain("apps/desktop/src/local-actions.ts");
});

test("Server Actions, server-only and app/ imports fail; dynamic imports and re-exports count", () => {
  const result = check({
    "apps/desktop/src/main.tsx": main,
    "apps/desktop/src/screen.tsx": screen,
    "components/Row.tsx": [
      'import "server-only";',
      'import { save } from "@/lib/actions";',
      'export { Page } from "@/app/(app)/timeline/page";',
      'export const lazy = () => import("next/dynamic");',
      'export const Row = save;',
    ].join("\n"),
    "lib/actions.ts": '// comment first\n"use server";\nimport { cookies } from "next/headers";\nexport const save = cookies;',
    "app/(app)/timeline/page.tsx": 'import { redirect } from "next/navigation";\nexport const Page = redirect;',
  });
  expect(result.violations.map((violation) => [violation.line, violation.reason])).toEqual([
    [1, "imports server-only code"],
    [2, 'imports lib/actions.ts, a "use server" module (Server Action)'],
    [3, "imports app/(app)/timeline/page.tsx, which is under app/ (web-only)"],
    [4, "imports Next.js"],
  ]);
  // The forbidden modules themselves are not walked, so their own Next.js imports add no noise.
  expect(result.files).not.toContain("lib/actions.ts");
});

test("type-only imports are erased and allowed; a value import of the same module is not", () => {
  const typeOnly = check({
    "apps/desktop/src/main.tsx": main,
    "apps/desktop/src/screen.tsx": screen,
    "components/Row.tsx": [
      'import type { Route } from "next";',
      'import { type ReadonlyURLSearchParams } from "next/navigation";',
      'export type { Metadata } from "next";',
      'export type Load = typeof import("next/headers");',
      'import type { Save } from "@/lib/actions";',
      'export const Row = 1;',
    ].join("\n"),
    "lib/actions.ts": '"use server";\nexport type Save = () => void;',
  });
  expect(typeOnly.violations).toEqual([]);
  const mixed = check({
    "apps/desktop/src/main.tsx": main,
    "apps/desktop/src/screen.tsx": screen,
    "components/Row.tsx": 'import { type ReadonlyURLSearchParams, useRouter } from "next/navigation";\nexport const Row = useRouter;',
  });
  expect(mixed.violations).toHaveLength(1);
});

test("a baseline entry accepts one import, is still walked, and fails when it goes stale", () => {
  const files = {
    "apps/desktop/src/main.tsx": 'import { fixtures } from "@/app/design-system/fixtures";\nexport const app = fixtures;',
    "app/design-system/fixtures.ts": 'export const fixtures = 1;',
  };
  const key = "apps/desktop/src/main.tsx -> @/app/design-system/fixtures";
  expect(check(files).violations).toHaveLength(1);
  const accepted = check(files, new Map([[key, "bench fixtures"]]));
  expect(accepted.violations).toEqual([]);
  expect(accepted.files).toContain("app/design-system/fixtures.ts");

  const regressed = check({
    ...files,
    "app/design-system/fixtures.ts": 'import Link from "next/link";\nexport const fixtures = Link;',
  }, new Map([[key, "bench fixtures"]]));
  expect(regressed.violations.map((violation) => violation.file)).toEqual(["app/design-system/fixtures.ts"]);

  const stale = check({ "apps/desktop/src/main.tsx": "export const app = 1;" }, new Map([[key, "bench fixtures"]]));
  expect(stale.staleBaseline).toEqual([key]);
  expect(formatReport(stale)).toContain("Delete them");
});

test("readModule finds a leading use-server directive only", () => {
  expect(readModule("a.ts", '/* header */\n"use server";\nexport const a = 1;').useServer).toBe(true);
  expect(readModule("a.ts", "'use server'\nexport const a = 1;").useServer).toBe(true);
  expect(readModule("a.ts", 'export async function a() { "use server"; }').useServer).toBe(false);
  expect(readModule("a.ts", '"use client";\nexport const a = 1;').useServer).toBe(false);
});

test("an unknown Vite alias is reported, because it changes what the Mac loads", () => {
  expect(unknownViteAliases('export default { resolve: { alias: { "@": root } } };')).toEqual([]);
  expect(unknownViteAliases('export default { resolve: { alias: { "@": root, "next/link": stub } } };')).toEqual(["next/link"]);
});

test("the current tree keeps the shared-component boundary", () => {
  const started = performance.now();
  const result = checkRepository(path.resolve(__dirname, ".."));
  expect(formatReport(result), formatReport(result)).toBe("");
  // Guards against a walk that silently resolves nothing.
  expect(result.sharedFiles.length).toBeGreaterThan(100);
  expect(result.sharedFiles).toContain("packages/ui/runtime.tsx");
  expect(result.sharedFiles.some((file) => file.startsWith("packages/core/src/"))).toBe(true);
  expect(performance.now() - started).toBeLessThan(10_000);
}, 20_000);
