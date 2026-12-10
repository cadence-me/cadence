import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { findPureNodeTestFiles, hasPositionalTestFilter } from "./scripts/vitest-config-helpers.mjs";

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
 * opt-in env flag or explicit positional test filter (or `related`) is passed.
 * Excluding them from default discovery avoids spawning ~41 idle workers while
 * preserving `vitest run <file>`, `vitest related`, `desktop:contract:test`,
 * `supabase-rehearsal.sh`, `advisor:*`, and `chat:*`.
 */
const hasExplicitTestArg = hasPositionalTestFilter(process.argv.slice(2));

const gatedExcludes: string[] = [];
if (!hasExplicitTestArg) {
  if (
    !Object.keys(process.env).some(
      (k) =>
        k.startsWith("CADENCE_LOCAL_") ||
        k.startsWith("CADENCE_ACCEPT_") ||
        k.startsWith("CADENCE_MCP_") ||
        k.endsWith("_E2E_URL") ||
        k === "CADENCE_OAUTH_MAINTENANCE_LOCAL",
    )
  ) {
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
  if (process.env.CADENCE_SYNC_CHAOS !== "1") {
    // The sync chaos simulator and its repros need a loopback Supabase stack and the SQLite contract binary.
    gatedExcludes.push("tests/**/*.sim.test.*");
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

const pureNodeFiles = runWebClientTest ? [] : findPureNodeTestFiles(rootDir);
/**
 * Ticket 401: run @js-temporal/polyfill on native BigInt, as the web and Mac builds do. The polyfill
 * imports `jsbi`; the alias swaps in packages/core/src/temporal-native-bigint.ts. Inlining the
 * polyfill sends it through Vite's resolver, so the alias applies (an externalized package would
 * load `jsbi` through Node instead).
 */
const alias = { "@": rootDir, jsbi: path.join(rootDir, "packages/core/src/temporal-native-bigint.ts") };
const server = { deps: { inline: ["@js-temporal/polyfill"] } };

export default defineConfig({
  resolve: { alias },
  test: {
    server,
    pool: "threads",
    exclude: commonExclude,
    environment: "node",
    globals: true,
    projects: runWebClientTest
      ? [
          {
            resolve: { alias },
            test: {
              server,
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
              server,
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
              server,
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
