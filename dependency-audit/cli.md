# npm tools pinned in scripts

Both upgrades were tried separately against the baseline source on Node 24.22.3. Both were reverted. npm resolves these commands outside Cadence’s workspace lockfile. [Captured candidate and rollback output](evidence/supplemental-npm.txt)

| CLI | Starting pin | Latest stable tested | Reason for rollback |
| --- | --- | --- | --- |
| `@sequenzy/cli` | 0.0.34 | 0.0.233 | `agents:check` requires the reviewed 0.0.34 invocation. [Pin assertion](../scripts/check-agents.mjs#L289) |
| `@modelcontextprotocol/inspector` | 2.13.0 | 2.17.0 | The readiness test requires a message beginning with “missing MCP Inspector 2.13.0”. The 2.17.0 installation instruction fails that assertion. [Readiness test](../tests/acceptance-client-runners.test.mjs#L433) |

## Sequenzy

0.0.233 reported the expected version and opened the transactional command group. Comparing the two published CLIs’ help found all earlier top-level command names present. The newer `send` accepts multiple recipients and keeps the single-recipient template and variable options used by Cadence. No breaking change to the documented Cadence commands was identified in this offline check. Provider authentication and email delivery were outside this test. [Sequenzy CLI documentation](https://docs.sequenzy.com/concepts/cli) · [Package metadata](https://registry.npmjs.org/@sequenzy%2fcli/latest)

The full Vitest suite passed with 8,443 passed and 318 skipped. The independent governance check failed the exact-version assertion. Restoring 0.0.34 made governance pass again.

## MCP Inspector

Cadence’s cache discovery found 2.17.0. Both versions initialized against the same loopback HTTP fixture, listed its tool, called it and returned success through Cadence’s result parser. The smoke used a synthetic bearer credential and the runner’s CLI arguments. It did not exercise hosted OAuth, macOS or a deployed MCP client. Governance passed on the candidate. Vitest reported 8,442 passed, 318 skipped and the one readiness-test failure listed above.

The Node engine range tightened from `>=22.19.0` to `^22.23.4 || ^24.22.1 || >=26.12.1`. Load-test latency and p99 now count only successful calls. CLI prompt arguments now pass through as strings. Inspector also added bounds on streamed events. [2.14 release](https://github.com/modelcontextprotocol/inspector/releases/tag/2.14.0) · [2.15 release](https://github.com/modelcontextprotocol/inspector/releases/tag/2.15.0) · [2.16 release](https://github.com/modelcontextprotocol/inspector/releases/tag/2.16.0) · [2.17 release](https://github.com/modelcontextprotocol/inspector/releases/tag/2.17.0)

All 84 tests in the separate browser-runner suite passed on Inspector 2.17.0. After restoring the 2.13.0 pin and readiness text, all 44 tests in the previously failing acceptance-client test file passed. The temporary source copy then matched its starting commit for every tracked file.

## Version references checked against source

* Cadence pins both the MCP server and client SDKs to 2.4.0. The internal integration runbook now names the installed client. The public transport paragraph still names 2.3.1 in the present tense. Both SDKs were at 2.3.1 in the October 18 manifest (`e34ec06f`) and already at 2.4.0 on the merged base. Ticket 390 recorded the stale version sentence in [messaging entry P-099](../docs/MESSAGING_CHANGES.md#p-099-developer-docs-say-cadence-implements-no-mcp-apps-views-or-resources-d36) for Ticket 246. The later Inspector 2.11.0 and 2.13.0 QA references describe observations from those specific clients. [Integration runbook](../docs/MCP_INTEGRATION.md#L384) · [Public transport paragraph](../apps/marketing/src/data/developers.ts#L338)
* The dependency versions in Ticket 099’s open-source decision record describe the August 25 review. The public repository release gate similarly identifies its audited executable commit, `6c07538f`. Its Next, Astro, PostCSS and sharp versions belong to that release. Both historical records retain their original versions. [Ticket 099 review](../docs/OPEN_SOURCE_DECISION_PACKET.md#L8) · [Release gate basis](../docs/PUBLIC_REPOSITORY_RELEASE.md#L12)
* The Supabase rehearsal explicitly requires CLI 2.105.0 and uses the pinned platform package’s Go binary. The runbooks’ current version agrees with that assertion and the reconciled lock. Other version references in dated release packets describe their original runs. [Rehearsal check](../scripts/supabase-rehearsal.sh#L132) · [Operations runbook](../docs/OPERATIONS.md#L121) · [Supabase runbook](../docs/SUPABASE_WORKFLOW.md#L19)
