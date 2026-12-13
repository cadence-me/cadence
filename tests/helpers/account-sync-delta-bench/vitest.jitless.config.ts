import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Ticket 410 benchmark, no-JIT run (the iPhone has no JIT). The worker is a forked process
 * with `--jitless`; vite itself stays on the JIT because it needs WebAssembly. The aliases are
 * the root config's (vitest.config.ts).
 *
 *   npm run -s local -- exec -- npx vitest bench --run --config tests/helpers/account-sync-delta-bench/vitest.jitless.config.ts
 */
const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
const alias = { "@": rootDir, jsbi: path.join(rootDir, "packages/core/src/temporal-native-bigint.ts") };

export default defineConfig({
  root: rootDir,
  resolve: { alias },
  test: {
    server: { deps: { inline: ["@js-temporal/polyfill"] } },
    pool: "forks",
    execArgv: ["--jitless"],
    environment: "node",
    globals: true,
    include: [],
    benchmark: { include: ["tests/account-sync-delta.bench.ts"] },
  },
});
