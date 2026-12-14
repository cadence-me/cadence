// Loads a TypeScript module from a plain Node script, without a build step.
//
//   const core = await loadTs("/abs/packages/core/src/integration/index.ts", { root });
//
// The entry is bundled in memory with esbuild and imported through a data: URL.
// Node's own type stripping cannot load the core graph: it has extensionless
// imports and constructor parameter properties. Imports resolve as they do in
// the app: "@/x" is <root>/x, and "@cadence/<package>/x" follows the exports
// of packages/<package>/package.json through the workspace link in
// node_modules. The bundle runs the top-level code of every module it reaches,
// so load only modules that are safe to import.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const cache = new Map();

/** Resolves to the module namespace of a TypeScript entry. One bundle per entry path in a process. */
export function loadTs(entryAbsolutePath, { root = REPOSITORY_ROOT } = {}) {
  const entry = path.resolve(entryAbsolutePath);
  if (!cache.has(entry)) cache.set(entry, bundleAndImport(entry, path.resolve(root)));
  return cache.get(entry);
}

async function bundleAndImport(entry, root) {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    // A CommonJS dependency calls require() for Node built-ins; an ES module has none.
    banner: {
      js: `import { createRequire as __createRequire } from "node:module"; const require = __createRequire(${JSON.stringify(pathToFileURL(path.join(root, "package.json")).href)});`,
    },
    plugins: [
      {
        name: "cadence-root-alias",
        setup(context) {
          context.onResolve({ filter: /^@\// }, (args) =>
            context.resolve(`./${args.path.slice(2)}`, { resolveDir: root, kind: args.kind }),
          );
        },
      },
    ],
  });
  const code = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${code}`);
}
