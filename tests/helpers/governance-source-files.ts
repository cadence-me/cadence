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

const HASH_COMMENT_EXTENSIONS = new Set([".toml", ".yml", ".yaml"]);

/**
 * Returns the text with comments replaced by spaces, so a scan for a forbidden
 * name does not fail on a sentence that only mentions it. Line breaks stay, so
 * line numbers still match.
 *
 * TOML and YAML: whole-line `#` comments. HTML: `<!-- -->`. Everything else:
 * `//` and block comments outside string literals. A quote left open ends at
 * the line break (only template literals span lines), so a quote inside a
 * regular expression cannot hide the rest of the file.
 */
export function stripComments(text: string, file: string): string {
  const extension = path.extname(file);
  const blank = (comment: string) => comment.replace(/[^\n]/g, " ");
  if (HASH_COMMENT_EXTENSIONS.has(extension)) return text.replace(/^[ \t]*#.*$/gm, blank);
  if (extension === ".html") return text.replace(/<!--[\s\S]*?-->/g, blank);
  let out = "";
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      out += char;
      if (char === "\\" && index + 1 < text.length) {
        index += 1;
        out += text[index];
      } else if (char === quote || (char === "\n" && quote !== "`")) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
    } else if (char === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index);
      const stop = end === -1 ? text.length : end;
      out += " ".repeat(stop - index);
      index = stop - 1;
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += blank(text.slice(index, stop));
      index = stop - 1;
    } else {
      out += char;
    }
  }
  return out;
}

let cachedCode: SourceFile[] | null = null;

/** Every source file with its comments blanked. */
export function sourceCode(): SourceFile[] {
  cachedCode ??= sourceFiles().map(({ file, text }) => ({ file, text: stripComments(text, file) }));
  return cachedCode;
}
