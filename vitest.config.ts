import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

/**
 * The web client runner tests drive headless Chrome and only cover the
 * acceptance tooling under scripts/. `npm run test` skips them.
 * `npm run test:web-client` and the "Web client runner" workflow run them.
 */
const WEB_CLIENT_TEST = "tests/acceptance-web-client/**";
const runWebClientTest = process.env.CADENCE_WEB_CLIENT_TEST === "1";

/**
 * Gated suites that unconditionally skip in default `npm run test` unless an
 * opt-in env flag or explicit test path is passed. Excluding them from default
 * discovery avoids spawning ~42 idle workers on every run while preserving
 * `vitest run <file>`, `vitest related`, `desktop:contract:test`,
 * `supabase-rehearsal.sh`, `advisor:*`, and `chat:*`.
 */
const hasExplicitTestArg = process.argv
  .slice(2)
  .some((arg) => !arg.startsWith("-") && !["run", "related", "watch", "bench", "list"].includes(arg));

const gatedExcludes: string[] = [];
if (!hasExplicitTestArg) {
  if (!Object.keys(process.env).some((k) => k.startsWith("CADENCE_LOCAL_") || k.startsWith("CADENCE_ACCEPT_") || k.startsWith("CADENCE_MCP_") || k.endsWith("_E2E_URL") || k === "CADENCE_OAUTH_MAINTENANCE_LOCAL")) {
    const testsDir = path.join(rootDir, "tests");
    if (fs.existsSync(testsDir)) {
      for (const name of fs.readdirSync(testsDir)) {
        // Keep integration-idempotency: it includes 5 ungated unit tests that always run.
        if (name.includes(".local-integration.test.") && name !== "integration-idempotency.local-integration.test.ts") {
          gatedExcludes.push(`tests/${name}`);
        }
      }
    }
  }
  if (!["CADENCE_ADVISOR_EVAL", "CADENCE_ADVISOR_GRADE", "CADENCE_CHAT_EVAL", "CADENCE_CHAT_GRADE"].some((k) => process.env[k] === "1")) {
    gatedExcludes.push("tests/**/*.live.test.*");
  }
  if (process.env.CADENCE_SQLITE_CONTRACT !== "1") {
    gatedExcludes.push("tests/desktop-store-contract.test.ts", "tests/desktop-portability-contract.test.ts");
  }
  if (process.env.CADENCE_SUPABASE_CONTRACT !== "1") {
    gatedExcludes.push("tests/behavior-store-supabase.contract.test.ts");
  }
  if (process.env.CADENCE_RELEASE_CRYPTO !== "1") {
    gatedExcludes.push("tests/desktop-release-signature.test.ts");
  }
}

const commonExclude = [
  ...configDefaults.exclude,
  ".local/**",
  ".claude/**",
  ...(runWebClientTest ? [] : [WEB_CLIENT_TEST]),
  ...gatedExcludes,
];

/**
 * Pure Node test files that neither mock modules, mutate process.env/globals,
 * nor request jsdom can safely share worker contexts (`isolate: false`),
 * eliminating hundreds of redundant worker initializations per run.
 */
function findPureNodeTestFiles(): string[] {
  const testsDir = path.join(rootDir, "tests");
  if (!fs.existsSync(testsDir)) return [];
  const pure: string[] = [];
  const stack = [testsDir];
  const needsIsolation = /\b(?:vi\.mock|vi\.doMock|vi\.resetModules|vi\.stubGlobal|vi\.stubEnv|vi\.unstubAllGlobals|vi\.unstubAllEnvs|process\.chdir|globalThis\.|Object\.defineProperty\(\s*global|@vitest-environment)\b|\bprocess\.env\.[A-Z0-9_]+\s*=|\bdelete\s+process\.env\./;

  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "acceptance-web-client" || entry.name === "fixtures" || entry.name === "sql" || entry.name === "helpers") continue;
        stack.push(full);
        continue;
      }
      if (!/\.test\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (entry.name.includes(".local-integration.") || entry.name.includes(".live.") || entry.name.includes(".dom.")) continue;
      const content = fs.readFileSync(full, "utf8");
      if (!needsIsolation.test(content)) {
        pure.push(path.relative(rootDir, full).split(path.sep).join("/"));
      }
    }
  }
  return pure.sort();
}

const pureNodeFiles = runWebClientTest ? [] : findPureNodeTestFiles();
const alias = { "@": rootDir };

export default defineConfig({
  resolve: { alias },
  test: {
    pool: "threads",
    exclude: commonExclude,
    environment: "node",
    globals: true,
    projects: runWebClientTest
      ? [
          {
            resolve: { alias },
            test: {
              name: "web-client",
              pool: "threads",
              exclude: commonExclude,
              environment: "node",
              globals: true,
            },
          },
        ]
      : [
          {
            resolve: { alias },
            test: {
              name: "node-shared",
              pool: "threads",
              include: pureNodeFiles,
              exclude: commonExclude,
              environment: "node",
              globals: true,
              isolate: false,
            },
          },
          {
            resolve: { alias },
            test: {
              name: "isolated",
              pool: "threads",
              exclude: [...commonExclude, ...pureNodeFiles],
              environment: "node",
              globals: true,
              isolate: true,
            },
          },
        ],
  },
});
