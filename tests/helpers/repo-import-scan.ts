// Static import scanner shared by the drift guards in tests/vercel-ignore.test.ts and
// tests/ci-classify-changes.test.ts. It resolves relative, "@/..." and workspace
// specifiers to repository files and caches every lookup for the life of the worker.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const REPO_ROOT = resolve(__dirname, "../..");

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".cjs", ".astro", ".json", ".css"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", ".next", ".astro", "target", "coverage"]);
const IMPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /@import\s+(?:url\()?["']([^"']+)["']/g,
];
// The marketing example bundle loads repository files through runnerImport("<repo path>").
const RUNNER_IMPORT = /\brunnerImport\s*\(\s*["']([^"']+)["']/g;
const WORKSPACE_PACKAGES: Record<string, string> = {
  "@cadence/core": "packages/core",
  "@cadence/ui": "packages/ui",
};

const fileCache = new Map<string, string | null>();
const importCache = new Map<string, string[]>();
const exportsCache = new Map<string, Record<string, string>>();

export function toRepoPath(file: string): string {
  return relative(REPO_ROOT, file).replaceAll("\\", "/");
}

/** True when `file` is one of `paths` or sits under one of them. */
export function covered(file: string, paths: readonly string[]): boolean {
  return paths.some((path) => file === path || file.startsWith(`${path}/`));
}

/** The PATHS=( ... ) block of a Vercel ignore script. */
export function readIgnoreScriptPaths(script: string): string[] {
  const text = readFileSync(join(REPO_ROOT, script), "utf8");
  const block = /^PATHS=\(\n([\s\S]*?)^\)/m.exec(text);
  if (!block) throw new Error(`${script} has no PATHS=( ... ) block`);
  return block[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function resolveFile(candidate: string): string | null {
  const cached = fileCache.get(candidate);
  if (cached !== undefined) return cached;
  const attempts = [
    candidate,
    ...SOURCE_EXTENSIONS.map((ext) => `${candidate}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => join(candidate, `index${ext}`)),
  ];
  const found = attempts.find((attempt) => existsSync(attempt) && statSync(attempt).isFile()) ?? null;
  fileCache.set(candidate, found);
  return found;
}

function packageExports(dir: string): Record<string, string> {
  let exports = exportsCache.get(dir);
  if (!exports) {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, dir, "package.json"), "utf8")) as {
      exports?: Record<string, string>;
    };
    exports = manifest.exports ?? {};
    exportsCache.set(dir, exports);
  }
  return exports;
}

function resolveWorkspace(specifier: string): string | null {
  for (const [name, dir] of Object.entries(WORKSPACE_PACKAGES)) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const subpath = specifier === name ? "." : `./${specifier.slice(name.length + 1)}`;
    for (const [key, target] of Object.entries(packageExports(dir))) {
      if (key === subpath) return resolveFile(join(REPO_ROOT, dir, target));
      if (key.endsWith("/*") && subpath.startsWith(key.slice(0, -1))) {
        return resolveFile(join(REPO_ROOT, dir, target.replace("*", subpath.slice(key.length - 1))));
      }
    }
    return resolveFile(join(REPO_ROOT, dir, subpath));
  }
  return null;
}

// "@/..." means apps/marketing/src inside the marketing site and the repository root elsewhere.
function resolveSpecifier(specifier: string, importer: string): string | null {
  const bare = specifier.split("?")[0];
  if (bare.startsWith("./") || bare.startsWith("../")) return resolveFile(resolve(dirname(importer), bare));
  if (bare.startsWith("@/")) {
    const marketingSrc = join(REPO_ROOT, "apps/marketing/src");
    const base = importer.startsWith(`${marketingSrc}/`) ? marketingSrc : REPO_ROOT;
    return resolveFile(join(base, bare.slice(2)));
  }
  return resolveWorkspace(bare);
}

/** Absolute paths of the repository files that `file` imports. */
export function importsOf(file: string): string[] {
  const cached = importCache.get(file);
  if (cached) return cached;
  const found: string[] = [];
  if (!file.endsWith(".json")) {
    const text = readFileSync(file, "utf8");
    for (const pattern of IMPORT_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const target = resolveSpecifier(match[1], file);
        if (target) found.push(target);
      }
    }
    for (const match of text.matchAll(RUNNER_IMPORT)) {
      const target = resolveFile(join(REPO_ROOT, match[1]));
      if (target) found.push(target);
    }
  }
  importCache.set(file, found);
  return found;
}

/** Absolute paths of the source files under a repository-relative file or directory. */
export function listSourceFiles(entry: string): string[] {
  const absolute = join(REPO_ROOT, entry);
  if (!existsSync(absolute)) return [];
  if (statSync(absolute).isFile()) return [absolute];
  const files: string[] = [];
  for (const child of readdirSync(absolute, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(child.name) || child.name.startsWith(".")) continue;
    const path = join(entry, child.name);
    if (child.isDirectory()) files.push(...listSourceFiles(path));
    else if (SOURCE_EXTENSIONS.some((ext) => child.name.endsWith(ext))) files.push(join(REPO_ROOT, path));
  }
  return files;
}

/** Repository-relative paths of every file reachable by imports from `entries`. */
export function reachableFrom(entries: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...importsOf(file));
  }
  return new Set([...seen].map(toRepoPath));
}
