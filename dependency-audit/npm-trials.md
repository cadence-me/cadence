# Direct npm upgrade trials

## Original trials on 97a101b0

The original baseline clean install on Node 24.22.3 passed 8,443 tests in 615 files. Vitest skipped 318 tests. Each trial started from the previous passing lock, changed one logical dependency and installed the result with `npm ci`. A shared dependency was updated across its declaring workspaces in the same trial. The Tauri plugin and runtime trials included their required Rust counterparts. The result column includes the integrated decision for the Supabase CLI. [Original commands, test totals and log hashes](evidence/original-direct-npm.tsv)

| Dependency | Baseline → trial | Result | Evidence |
| --- | --- | --- | --- |
| `@ai-sdk/anthropic` | 4.0.105 → 4.0.112 | Kept | 8443 passed, 318 skipped (8761) |
| `@ai-sdk/openai` | 4.0.118 → 4.0.126 | Kept | 8443 passed, 318 skipped (8761) |
| `@supabase/supabase-js` | 2.119.0 → 2.119.2 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:build`. |
| `ai` | 7.0.173 → 7.0.185 | Kept | 8443 passed, 318 skipped (8761) |
| `lucide-react` | 1.80.0 → 1.84.0 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:build`. |
| `@cadence-fixture/supabase-js` | 2.107.0 → 2.119.2 | Held | Frozen QA compatibility fixture. See the frozen dependency check in `scripts/build-mcp-hosted-fixtures.mjs`. |
| `@types/node` | 22.19.20 → 22.20.7 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run typecheck`. |
| `@types/react` | 19.3.0 → 19.3.3 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:build`, `npm run typecheck`. |
| `agentmail-cli` | 1.10.0 → 1.10.2 | Kept | 8443 passed, 318 skipped (8761) |
| `eslint` | 10.14.0 → 10.16.0 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run lint`. |
| `eslint-config-next` | 16.4.5 → 16.4.6 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run lint`. |
| `playwright-core` | 1.64.1 → 1.65.1 | Kept | 8443 passed, 318 skipped (8761). 84 passed (84). Also ran `npm run test:web-client`. |
| `supabase` | 2.105.0 → 2.122.1 | Reverted | 8,443 Vitest tests passed and 318 skipped. The local rehearsal requires the 2.105.0 Go binary and its approved service images. Its actual version assertion exits 1 on 2.122.1. The root manifest now pins 2.105.0 exactly. |
| `vitest` | 5.1.0 → 5.1.2 | Kept | 8443 passed, 318 skipped (8761) |
| `@tauri-apps/cli` | 2.12.4 → 2.13.0 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:build`. |
| `vite` | 8.3.8 → 8.4.0 | Reverted | The rebuilt MCP day view differs from the committed bytes. 1 failed, 8442 passed, 318 skipped (8761) |
| `preact` | 10.27.3 → 10.29.8 | Reverted | The rebuilt MCP day view differs from the committed bytes. 1 failed, 8442 passed, 318 skipped (8761) |
| `nanoid` | 3.3.18 → 3.3.20 | Kept | 8443 passed, 318 skipped (8761) |
| `postcss` | 8.5.26 → 8.5.34 | Kept | 8443 passed, 318 skipped (8761) |
| `sharp` | 0.35.5 → 0.35.6 | Kept | 8443 passed, 318 skipped (8761) |
| `@tauri-apps/plugin-deep-link` | 2.6.2 → 2.6.3 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:dependencies:check`, `npm run desktop:build`. |
| `@tauri-apps/api` | 2.12.5 → 2.13.0 | Kept | 8443 passed, 318 skipped (8761). Also ran `npm run desktop:dependencies:check`, `npm run desktop:build`. |

## Additional published minor

`@modelcontextprotocol/ext-apps` 2.1.0 is an upstream stable release even though npm's `latest` tag points to 2.0.4. The separate 2.1.0 trial failed the same MCP day-view byte check. The HTML grew from 271,242 to 275,803 bytes, or from 72,799 to 73,981 bytes compressed. The suite recorded 8,442 passes, 318 skips and one failure. Restoring 2.0.4 made the byte check and all five tests in its test file pass. [Original failure and recovery output](evidence/supplemental-npm.txt). Version 2.1.0 enables a bidirectional WebMCP tool bridge by default in supporting hosts. [Upstream release](https://github.com/modelcontextprotocol/ext-apps/releases/tag/v2.1.0)

## Integration on c4dcad21

The merged base had already incorporated most upgrades in a separate audit. This reconciliation kept its package layout. The original direct trials account for 18 distinct retained dependency upgrades and three reversions (Supabase CLI, Vite and Preact). The separate published MCP Apps trial was also reverted. The two Tauri packages and brace-expansion account for three version changes from the merged base. Pinning the CLI changed its manifest range while preserving the merged base’s locked 2.105.0. [Earlier merged audit](../docs/qa/2026-11-30-dependency-audit/README.md)

The November 30 follow-up upgraded the shared web and desktop `@supabase/supabase-js` from 2.119.2 to 2.120.0 with exactly its five required 2.120.0 children. The test-fixture alias still resolves 2.107.0. The isolated trial passed a clean install, 8,480 tests (318 skipped), the desktop build and root typecheck. The final integrated lock changes nine versions relative to the merged base. [Integrated test and rehearsal evidence](evidence/npm-integration.txt)

The corrected CLI passed the project’s Docker proxy, CLI and rehearsal diagnostic tests (79). A real local, unlinked stack then passed all 175 migrations, 75 SQL fixtures, the RLS and account-sync smokes, the authenticated BehaviorStore contract, and all 95 database-backed integration tests in 16 files. Service health, loopback bindings and synthetic account cleanup passed. The operator-local run used the project proxy and the exact service images enforced by the rehearsal. [Rehearsal procedure](../docs/SUPABASE_WORKFLOW.md) · [Observed results](evidence/npm-integration.txt)
