import fs from "node:fs";
import path from "node:path";

/**
 * Lists the repository's own source and configuration files for the
 * governance tests. It walks the file system, not Git, so it also works in
 * the Dagger containers, which carry no Git data.
 *
 * Skipped: every directory whose name starts with a dot (`.git`, `.next`,
 * `.claude`, `.local`, `.github`), dependency and build output, and `tests/`,
 * which names forbidden values on purpose to prove they are refused.
 */

export const REPO_ROOT = path.resolve(__dirname, "..", "..");

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "gen",
  "coverage",
  "tests",
  "dependency-audit",
]);

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".astro",
  ".rs",
  ".html",
  ".toml",
  ".yml",
  ".yaml",
]);

export type SourceFile = { file: string; text: string };

function walk(root: string, relative: string, found: string[]) {
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      walk(root, child, found);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      found.push(child);
    }
  }
}

let cached: SourceFile[] | null = null;

/** Every source file, with repository-relative POSIX paths, sorted. */
export function sourceFiles(): SourceFile[] {
  if (cached) return cached;
  const found: string[] = [];
  walk(REPO_ROOT, "", found);
  cached = found.sort().map((file) => ({ file, text: fs.readFileSync(path.join(REPO_ROOT, file), "utf8") }));
  return cached;
}

/** True when the file's first statement is the "use client" directive. */
export function isClientModule(text: string): boolean {
  const withoutLeadingComments = text
    .replace(/^﻿/, "")
    .replace(/^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "");
  return /^(["'])use client\1/.test(withoutLeadingComments);
}
