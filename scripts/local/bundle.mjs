// Bundle a TypeScript entry that imports Cadence's own services (lib/, packages/core/)
// into one Node module, so a tool can call product code without Next.
//
//   import { bundleEntry, runBundle } from "./bundle.mjs";
//   const { outfile } = await bundleEntry({ entry: "scripts/local/seed-entry.ts", repoDir, name: "seed" });
//   const { status, stdout } = await runBundle(outfile, { env, input: { slug: "main" } });
//
// Product modules import three things that exist only inside a Next server:
// `server-only` (throws outside one), `next/headers` (request cookies) and `next/cache`
// (revalidation). They are replaced with stubs: `server-only` is empty, cache calls do
// nothing, and `cookies()`/`headers()` throw a clear error, because a tool has no request
// and must pass its own Supabase client to the `...ForUser` service functions instead.
//
// The bundle is rebuilt on every call (about 0.2 s), so it always reflects the working tree.
// Each run writes its own file, <name>.<pid>.<random>.mjs, removed when the process exits,
// so two runs in one worktree never execute each other's half-written bundle; files left by
// a run that was killed are removed by the next one.
// An entry reads its input as JSON from the variable named by INPUT_ENV (an empty value
// means no input); it must not import this file, or esbuild itself would be bundled into it.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { build } from "esbuild";
import { isPidAlive, LocalError, statePaths } from "./state.mjs";

export const INPUT_ENV = "CADENCE_LOCAL_BUNDLE_INPUT";

/** Module source for each stubbed import. Keys are import specifiers. */
export const NEXT_STUBS = Object.freeze({
  "server-only": "export {};",
  "next/headers": [
    'const outside = (name) => { throw new Error(`next/headers ${name}() was called outside a request. In a local tool, pass a Supabase client to the ...ForUser service instead of calling the cookie-based one.`); };',
    'export const cookies = async () => outside("cookies");',
    'export const headers = async () => outside("headers");',
    'export const draftMode = async () => outside("draftMode");',
  ].join("\n"),
  "next/cache": [
    "export const revalidatePath = () => {};",
    "export const revalidateTag = () => {};",
    "export const updateTag = () => {};",
    "export const refresh = () => {};",
    "export const cacheTag = () => {};",
    "export const cacheLife = () => {};",
    "export const unstable_cache = (fn) => fn;",
    "export const unstable_noStore = () => {};",
    "export const connection = async () => {};",
  ].join("\n"),
});

/** esbuild plugin that serves `stubs` (specifier -> module source) instead of the real modules. */
export function stubPlugin(stubs = NEXT_STUBS) {
  const names = Object.keys(stubs);
  return {
    name: "cadence-local-stubs",
    setup(buildApi) {
      if (names.length === 0) return;
      const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
      const filter = new RegExp(`^(?:${escaped.join("|")})$`);
      buildApi.onResolve({ filter }, (args) => ({ path: args.path, namespace: "cadence-local-stub" }));
      buildApi.onLoad({ filter: /.*/, namespace: "cadence-local-stub" }, (args) => ({ contents: stubs[args.path], loader: "js" }));
    },
  };
}

/** The esbuild options for one entry. Pure, so tests can pin the conditions and stubs. */
export function bundleOptions({ entry, outfile, repoDir, stubs = {}, define = {}, external = [] }) {
  return {
    entryPoints: [isAbsolute(entry) ? entry : resolve(repoDir, entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    absWorkingDir: repoDir,
    tsconfig: join(repoDir, "tsconfig.json"),
    nodePaths: [join(repoDir, "node_modules")],
    // The same export condition Next uses for server code.
    conditions: ["react-server"],
    logLevel: "silent",
    sourcemap: "inline",
    define,
    external,
    plugins: [stubPlugin({ ...NEXT_STUBS, ...stubs })],
    // CommonJS dependencies inside the bundle call require().
    banner: { js: "import { createRequire as __cadenceLocalRequire } from 'node:module'; const require = __cadenceLocalRequire(import.meta.url);" },
  };
}

/** `<name>.<pid>.<random>.mjs`: one file per run. */
export function bundleFileName(name, pid = process.pid, random = randomUUID().slice(0, 8)) {
  return `${name}.${pid}.${random}.mjs`;
}

/** The pid a bundle file name records, or null for any other file. Pure. */
export function bundleFilePid(fileName) {
  const match = /^[a-z0-9][a-z0-9-]*\.(\d+)\.[0-9a-f]{8}\.mjs$/.exec(fileName);
  return match ? Number(match[1]) : null;
}

/** Bundle files whose run is gone (killed before its exit cleanup), plus the old fixed names. Pure. */
export function orphanBundleFiles(fileNames, { alive = isPidAlive, pid = process.pid } = {}) {
  return fileNames.filter((fileName) => {
    if (/^[a-z0-9][a-z0-9-]*\.mjs$/.test(fileName)) return true;
    const owner = bundleFilePid(fileName);
    return owner !== null && owner !== pid && !alive(owner);
  });
}

const ownBundles = new Set();
let cleanupRegistered = false;
function removeOwnBundles() {
  for (const file of ownBundles) rmSync(file, { force: true });
  ownBundles.clear();
}

/**
 * Bundle `entry` (path relative to the repo, or absolute) to a file of its own under
 * <worktree>/.local/cadence-local/bundles/ and return `{ outfile, warnings }`. The file is
 * removed when this process exits. `outfile` overrides the path (and the caller owns it).
 * `stubs` adds or replaces stubbed imports: { "module-name": "export const x = 1;" }.
 */
export async function bundleEntry({ entry, repoDir, name, outfile = null, stubs = {}, define = {}, external = [] }) {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name ?? "")) throw new LocalError("bundleEntry needs a short lowercase name.", { exitCode: 2 });
  const bundlesDir = statePaths({ repoDir }).worktree.bundlesDir;
  const target = outfile ?? join(bundlesDir, bundleFileName(name));
  mkdirSync(dirname(resolve(target)), { recursive: true, mode: 0o700 });
  if (!outfile) {
    let existing = [];
    try { existing = readdirSync(bundlesDir); } catch { existing = []; }
    for (const orphan of orphanBundleFiles(existing)) rmSync(join(bundlesDir, orphan), { force: true });
    ownBundles.add(target);
    if (!cleanupRegistered) { cleanupRegistered = true; process.once("exit", removeOwnBundles); }
  }
  try {
    const result = await build(bundleOptions({ entry, outfile: target, repoDir, stubs, define, external }));
    return { outfile: target, warnings: result.warnings.map((warning) => warning.text) };
  } catch (error) {
    const messages = Array.isArray(error?.errors)
      ? error.errors.slice(0, 12).map((problem) => `${problem.location ? `${problem.location.file}:${problem.location.line}: ` : ""}${problem.text}`)
      : [error instanceof Error ? error.message : String(error)];
    throw new LocalError(`Could not bundle ${entry}; the working tree does not compile for it.`, {
      details: messages, fix: "npm run --silent typecheck   # shows the same errors with types",
    });
  }
}

/**
 * Run a bundle with exactly `env` (build it with createLocalAppEnv). `input` reaches the
 * entry as JSON in CADENCE_LOCAL_BUNDLE_INPUT. stdout is returned, stderr is passed through
 * unless `stderr: "pipe"`.
 */
export function runBundle(outfile, { env, input = undefined, args = [], cwd = undefined, stderr = "inherit", timeoutMs = 300_000 } = {}) {
  if (!env || typeof env !== "object") throw new LocalError("runBundle needs the environment from createLocalAppEnv.", { exitCode: 2 });
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ["--enable-source-maps", outfile, ...args], {
      cwd, env: input === undefined ? env : { ...env, [INPUT_ENV]: JSON.stringify(input) }, stdio: ["ignore", "pipe", stderr],
    });
    let stdout = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    if (stderr === "pipe") child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const stop = () => child.kill("SIGTERM");
    process.once("exit", stop);
    child.once("error", (error) => { clearTimeout(timer); process.removeListener("exit", stop); fail(error); });
    child.once("close", (status, signal) => {
      clearTimeout(timer);
      process.removeListener("exit", stop);
      done({ status: status ?? (signal ? 1 : 0), signal, stdout, stderr: errors });
    });
  });
}
