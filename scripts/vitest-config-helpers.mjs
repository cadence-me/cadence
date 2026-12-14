import fs from "node:fs";
import path from "node:path";

const SUBCOMMANDS = new Set(["run", "watch", "dev", "bench", "list", "typecheck"]);

/**
 * Vitest CLI options that consume the following whitespace-separated argument as their value.
 * Keeping this list explicit prevents `--maxWorkers 2` or `-t "pattern"` from being mistaken
 * for a positional test-file filter.
 */
const OPTIONS_WITH_VALUE = new Set([
  "-c", "--config",
  "-r", "--root",
  "--dir",
  "--mode",
  "--pool",
  "--maxWorkers", "--minWorkers", "--maxConcurrency",
  "--shard",
  "--reporter", "--outputFile",
  "--project",
  "--environment",
  "--testTimeout", "--hookTimeout", "--teardownTimeout",
  "--retry", "--bail",
  "--exclude",
  "-t", "--testNamePattern",
  "--sequence.seed",
  "--api", "--browser",
  "--coverage.provider",
  "--mergeReports", "--blobDirectory",
  "--changed",
  "--execArgv",
  "--inspect", "--inspectBrk",
]);

/**
 * Returns true when Vitest CLI arguments include a positional test filter or the `related`
 * subcommand, so default gated-suite exclusions should be lifted.
 *
 * @param {readonly string[]} argv Arguments after the executable and script name (`process.argv.slice(2)`).
 * @returns {boolean}
 */
export function hasPositionalTestFilter(argv) {
  let expectValue = false;
  let afterDoubleDash = false;

  for (const arg of argv) {
    if (expectValue) {
      expectValue = false;
      continue;
    }
    if (afterDoubleDash) return true;
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "related") return true;
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && OPTIONS_WITH_VALUE.has(arg)) {
        expectValue = true;
      }
      continue;
    }
    if (SUBCOMMANDS.has(arg)) continue;
    return true;
  }

  return false;
}

const ENVIRONMENT_DIRECTIVE = /@vitest-environment\b/i;
const BROWSER_OR_DOM_REFERENCE =
  /@testing-library\/|\b(?:jsdom|happy-dom|HTMLElement|HTMLDialogElement|ResizeObserver|localStorage|sessionStorage|navigator)\b|\b(?:window|document)\s*(?:\.|\[)|\bglobalThis\.(?:window|document)\b|\btypeof\s+(?:window|document)\b/;
const STATE_OR_MOCK_MUTATION =
  /\b(?:vi\.mock|vi\.doMock|vi\.unmock|vi\.resetModules|vi\.stubGlobal|vi\.stubEnv|vi\.unstubAllGlobals|vi\.unstubAllEnvs|vi\.useFakeTimers|vi\.spyOn|process\.chdir|globalThis|Object\.defineProperty|Reflect\.defineProperty)\b|\bprocess\.env\.[A-Z0-9_]+\s*=|\bdelete\s+process\.env\.|\bObject\.assign\s*\(\s*process\.env\b/;
const LOCAL_IMPORT_SPECIFIER =
  /(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s+["'](\.[^"']+)["']|\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g;
const RESOLVE_EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function resolveLocalFile(fromFile, specifier, existsSync) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${base}${ext}`;
    if (existsSync(candidate)) return candidate;
  }
  for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
    const indexCandidate = path.join(base, `index${ext}`);
    if (existsSync(indexCandidate)) return indexCandidate;
  }
  return null;
}

/**
 * Conservatively decides whether a test source file (and any local test helpers it imports)
 * is safe to execute in Vitest's shared non-isolated Node worker pool (`isolate: false`).
 *
 * Unknown, browser/DOM, `.tsx`/`.jsx`, mocked, or global/env-mutating files default to isolated.
 *
 * @param {string} absoluteFile
 * @param {{
 *   rootDir: string,
 *   readFile?: (file: string) => string,
 *   existsSync?: (file: string) => boolean,
 *   cache?: Map<string, boolean>,
 * }} options
 * @returns {boolean}
 */
export function isPureNodeTestFile(
  absoluteFile,
  {
    rootDir,
    readFile = (file) => fs.readFileSync(file, "utf8"),
    existsSync = (file) => fs.existsSync(file) && fs.statSync(file).isFile(),
    cache = new Map(),
  },
) {
  const rel = path.relative(rootDir, absoluteFile).split(path.sep).join("/");
  const baseName = path.basename(rel);

  // Only plain .ts/.mjs/.js test files without DOM/gated markers may opt into shared workers.
  if (!/\.test\.[cm]?[jt]s$/.test(baseName)) return false;
  if (/(?:[.-]dom[.-]|\.local-integration\.|\.live\.|\.contract\.)/i.test(baseName)) return false;

  const testsRoot = path.resolve(rootDir, "tests");
  const inspectModule = (file, visiting) => {
    if (cache.has(file)) return cache.get(file);
    if (visiting.has(file)) return true;
    visiting.add(file);

    let content;
    try {
      content = readFile(file);
    } catch {
      cache.set(file, false);
      return false;
    }

    if (
      ENVIRONMENT_DIRECTIVE.test(content) ||
      BROWSER_OR_DOM_REFERENCE.test(content) ||
      STATE_OR_MOCK_MUTATION.test(content)
    ) {
      cache.set(file, false);
      return false;
    }

    for (const match of content.matchAll(LOCAL_IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2];
      if (!specifier) continue;
      const resolved = resolveLocalFile(file, specifier, existsSync);
      if (!resolved) continue;
      const insideTests = resolved === testsRoot || resolved.startsWith(`${testsRoot}${path.sep}`);
      if (!insideTests) continue;
      if (/\.[cm]?[jt]sx$/.test(resolved) || !inspectModule(resolved, visiting)) {
        cache.set(file, false);
        return false;
      }
    }

    cache.set(file, true);
    return true;
  };

  return inspectModule(path.resolve(absoluteFile), new Set());
}

/**
 * Walks `tests/` and returns repo-relative POSIX paths of test files eligible for `node-shared`.
 *
 * @param {string} rootDir
 * @returns {string[]}
 */
export function findPureNodeTestFiles(rootDir) {
  const testsDir = path.join(rootDir, "tests");
  if (!fs.existsSync(testsDir)) return [];
  const pure = [];
  const cache = new Map();
  const stack = [testsDir];

  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (["acceptance-web-client", "fixtures", "sql", "helpers"].includes(entry.name)) continue;
        stack.push(full);
        continue;
      }
      if (!/\.test\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (isPureNodeTestFile(full, { rootDir, cache })) {
        pure.push(path.relative(rootDir, full).split(path.sep).join("/"));
      }
    }
  }
  return pure.sort();
}
