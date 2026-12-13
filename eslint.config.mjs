import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Reading Web Storage can throw (blocked site data, some private modes) and it is absent
// during server rendering. lib/ui/browser-storage.ts holds the one guarded access.
const STORAGE_MESSAGE =
  "Use getLocalStorage/getSessionStorage/readLocalItem/writeLocalItem from @/lib/ui/browser-storage instead; reading Web Storage directly can throw.";
const STORAGE_NAMES = ["localStorage", "sessionStorage"];
const STORAGE_OWNERS = ["window", "globalThis", "self"];

// `new Date("2026-01-31")` and `Date.parse("2026-01-31")` read a bare calendar date as UTC
// midnight, which is the previous local day west of Greenwich (docs/DATETIME_STRATEGY.md).
const CALENDAR_DATE_MESSAGE =
  "A calendar date has no instant: Date parses \"YYYY-MM-DD\" as UTC midnight. Use Temporal.PlainDate.from(\"YYYY-MM-DD\") from @js-temporal/polyfill, or the core time helpers (localDayBounds, zonedInstant, localDateAt in @cadence/core/resolvers/time.resolver).";
const CALENDAR_DATE_ARGUMENT =
  ":matches(Literal[value=/^\\d{4}-\\d{2}-\\d{2}$/], TemplateLiteral[expressions.length=0][quasis.0.value.cooked=/^\\d{4}-\\d{2}-\\d{2}$/])";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    ignores: ["lib/ui/browser-storage.ts", "tests/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...STORAGE_NAMES.map((name) => ({ name, message: STORAGE_MESSAGE })),
      ],
      "no-restricted-properties": [
        "error",
        ...STORAGE_OWNERS.flatMap((object) =>
          STORAGE_NAMES.map((property) => ({ object, property, message: STORAGE_MESSAGE })),
        ),
      ],
    },
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    ignores: ["tests/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: `NewExpression[callee.name="Date"] > ${CALENDAR_DATE_ARGUMENT}.arguments:first-child`,
          message: CALENDAR_DATE_MESSAGE,
        },
        {
          selector: `CallExpression[callee.object.name="Date"][callee.property.name="parse"] > ${CALENDAR_DATE_ARGUMENT}.arguments:first-child`,
          message: CALENDAR_DATE_MESSAGE,
        },
      ],
    },
  },
  {
    // Ticket 408: the local runtime runs outside React and Tauri (a future iPhone host). The hard
    // gate is `npm run core:check`; this names the rule in the editor.
    files: ["packages/local-runtime/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          regex: "^(?!@cadence/core/|@js-temporal/polyfill$|\\./)",
          message: "The local runtime imports only @cadence/core, @js-temporal/polyfill and its own files; take everything else through its ports (packages/local-runtime/src/ports.ts).",
        }],
      }],
    },
  },
  globalIgnores([
    ".agents/**",
    ".local/**",
    ".claude/**",
    ".astro/**",
    "**/.astro/**",
    ".next/**",
    "apps/marketing/dist/**",
    "apps/desktop/dist/**",
    "apps/desktop/src-tauri/target/**",
    "apps/desktop/src-tauri/gen/**",
    "load-tests/.runs/**",
    "load-tests/.venv/**",
    "load-tests/**/__pycache__/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored upstream BehaviorLog validator; pinned by SHA-256 in tests/fixtures/behaviorlog-reference/SNAPSHOT.md.
    "tests/fixtures/behaviorlog-reference/validate.mjs",
  ]),
]);

export default eslintConfig;
