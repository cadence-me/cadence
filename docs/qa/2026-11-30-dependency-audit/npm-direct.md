# Direct npm dependencies

The lockfile resolves 48 external dependency locations across six manifests. Two CLI commands use explicit version pins. The table includes both TypeScript implementations and the frozen Supabase fixture.

| Dependency or alias | Workspace | Before | After | npm latest | Result |
| --- | --- | --- | --- | --- | --- |
| `@ai-sdk/anthropic` | root | 4.0.105 | 4.0.112 | 4.0.112 | Upgraded |
| `@ai-sdk/openai` | root | 4.0.118 | 4.0.126 | 4.0.126 | Upgraded |
| `@astrojs/check` | apps/marketing | 0.9.12 | 0.9.12 | 0.9.12 | Current |
| `@cadence-fixture/supabase-js → @supabase/supabase-js` | root | 2.107.0 | 2.107.0 | 2.119.2 | Reverted 2.119.2 — Clean install lost the required Phoenix fixture pin |
| `@fontsource-variable/ibm-plex-sans` | apps/marketing, packages/ui | 5.3.0 | 5.3.0 | 5.3.0 | Current |
| `@fontsource/ibm-plex-mono` | apps/marketing | 5.3.0 | 5.3.0 | 5.3.0 | Current |
| `@js-temporal/polyfill` | root, apps/desktop, apps/marketing, packages/core | 0.5.1 | 0.5.1 | 0.5.1 | Current |
| `@modelcontextprotocol/client` | root | 2.4.0 | 2.4.0 | 2.4.0 | Current |
| `@modelcontextprotocol/ext-apps` | packages/mcp-views | 2.0.4 | 2.0.4 | 2.0.4 | Current on the publisher’s latest channel. Version 2.1.0 is untagged. |
| `@modelcontextprotocol/inspector` | QA CLI | 2.13.0 | 2.13.0 | 2.17.0 | Reverted 2.17.0 — Readiness test requires 2.13.0 |
| `@modelcontextprotocol/server` | root | 2.4.0 | 2.4.0 | 2.4.0 | Current |
| `@sequenzy/cli` | QA CLI | 0.0.34 | 0.0.34 | 0.0.233 | Reverted 0.0.233 — Governance check requires 0.0.34 |
| `@supabase/ssr` | root | 0.12.7 | 0.12.7 | 0.12.7 | Current |
| `@supabase/supabase-js` | root, apps/desktop | 2.119.0 | 2.119.2 | 2.119.2 | Upgraded |
| `@tailwindcss/postcss` | root, apps/desktop | 4.3.5 | 4.3.5 | 4.3.5 | Current |
| `@tauri-apps/api` | apps/desktop | 2.12.5 | 2.12.5 | 2.13.0 | Reverted 2.13.0 — Tauri core minor mismatch |
| `@tauri-apps/cli` | apps/desktop | 2.12.4 | 2.13.0 | 2.13.0 | Upgraded |
| `@tauri-apps/plugin-deep-link` | apps/desktop | 2.6.2 | 2.6.2 | 2.6.3 | Reverted 2.6.3 — Tauri plugin patch mismatch |
| `@tauri-apps/plugin-updater` | apps/desktop | 2.14.1 | 2.14.1 | 2.14.1 | Current |
| `@types/node` | root | 22.19.20 | 22.20.7 | 26.6.11 | Upgraded |
| `@types/react` | root, apps/desktop | 19.3.0 | 19.3.3 | 19.3.3 | Upgraded |
| `@types/react-dom` | root, apps/desktop | 19.3.0 | 19.3.0 | 19.3.0 | Current |
| `@types/web-push` | root | 3.6.4 | 3.6.4 | 3.6.4 | Current |
| `@typescript/native → typescript` | root | 7.0.2 | 7.0.2 | 7.0.2 | Current |
| `agentmail-cli` | root | 1.10.0 | 1.10.2 | 1.10.2 | Upgraded |
| `ai` | root | 7.0.173 | 7.0.185 | 7.0.185 | Upgraded |
| `ajv` | root | 8.20.0 | 8.20.0 | 8.20.0 | Current |
| `astro` | apps/marketing | 7.4.13 | 7.4.13 | 7.4.13 | Current |
| `esbuild` | root | 0.28.2 | 0.28.2 | 0.28.2 | Current |
| `eslint` | root | 10.14.0 | 10.16.0 | 10.16.0 | Upgraded |
| `eslint-config-next` | root | 16.4.5 | 16.4.6 | 16.4.6 | Upgraded |
| `fflate` | apps/desktop | 0.8.3 | 0.8.3 | 0.8.3 | Current |
| `jsdom` | root | 31.0.1 | 31.0.1 | 31.0.1 | Current |
| `lucide-react` | root, apps/desktop | 1.80.0 | 1.84.0 | 1.84.0 | Upgraded |
| `next` | root | 16.4.6 | 16.4.6 | 16.4.6 | Current |
| `ohash` | packages/core | 2.0.12 | 2.0.12 | 2.0.12 | Current |
| `playwright-core` | root | 1.64.1 | 1.65.1 | 1.65.1 | Upgraded |
| `preact` | packages/mcp-views | 10.27.3 | 10.27.3 | 11.2.0 | Reverted 10.29.8 — MCP day-view bytes changed; 11.x is a major |
| `react` | root, apps/desktop, packages/ui | 19.3.1 | 19.3.1 | 19.3.1 | Current |
| `react-dom` | root, apps/desktop | 19.3.1 | 19.3.1 | 19.3.1 | Current |
| `supabase` | root | 2.105.0 | 2.105.0 | 3.4.0 | Reverted 2.122.1 — Rehearsal requires 2.105.0 |
| `tailwindcss` | root | 4.3.5 | 4.3.5 | 4.3.5 | Current |
| `typescript → @typescript/typescript6` | root | 6.0.2 | 6.0.2 | 6.0.2 | Current |
| `typescript` | apps/marketing | 6.0.3 | 6.0.3 | 7.0.2 | Major available |
| `typescript` | apps/desktop | 7.0.2 | 7.0.2 | 7.0.2 | Current |
| `vite` | apps/desktop, packages/mcp-views | 8.3.8 | 8.3.8 | 8.4.0 | Reverted 8.4.0 — MCP day-view bytes changed |
| `vite-plugin-singlefile` | packages/mcp-views | 2.3.4 | 2.3.4 | 2.3.4 | Current |
| `vitest` | root | 5.1.0 | 5.1.2 | 5.1.2 | Upgraded |
| `web-push` | root | 4.0.0 | 4.0.0 | 4.0.0 | Current |
| `zod` | packages/mcp-views | 4.6.7 | 4.6.7 | 4.6.7 | Current |

The five local workspaces all declare 0.1.0. Their versions come from this checkout. The root also declares overrides for esbuild, nanoid, postcss, sharp and svgo. The fixture-specific override pins Phoenix 0.4.2. The full lock inventory lists their resolved versions. [Full npm inventory](npm.tsv)

Version lookup used the npm registry’s `latest` tag. `get-intrinsic` also has an untagged release above that tag. The audit kept the supported release channel. [npm’s definition of latest](https://docs.npmjs.com/cli/v11/commands/npm-outdated/)

The compatibility notes cover upstream changes. The trial ledger records the package version, the commands run and the result. [Compatibility notes](npm-compatibility.md) · [Trial ledger](npm-trials.tsv)
