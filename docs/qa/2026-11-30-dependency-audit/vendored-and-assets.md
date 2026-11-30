# Vendored dependencies and public asset candidates

The package manifests do not list these copied tools and datasets. This inventory compares tracked files against the publishers’ releases on November 30, 2026.

| Dependency or dataset | Current in Cadence | Latest upstream | Evidence and compatibility |
| --- | --- | --- | --- |
| Unicode CLDR Windows timezone mapping | 48.2 | 49 | `lib/services/outlook-calendar-windows-zones.ts:3` pins the source tag, commit and file hash. Comparing all territory-001 rows found 139 in 48.2 and 142 in 49. Both releases map the original 139 identically. Release 49 adds Alberta, British Columbia and Manitoba Standard Time. This is a major release. [CLDR 49 source](https://github.com/unicode-org/cldr/blob/release-49/common/supplemental/windowsZones.xml) |
| BehaviorLog Bundle schema and conformance validator | Local 0.3.0-draft snapshot | Public main reports 0.2.0-draft at `441baa2c`. The repository publishes no version tags. | Both tracked files match the SHA-256 digests in `tests/fixtures/behaviorlog-reference/SNAPSHOT.md`. The older commit named in `THIRD_PARTY_NOTICES.md` does not identify the adopted snapshot. Switching to public main would remove support for Cadence’s newer draft. [Public schema](https://github.com/emixd12/BehaviorLog-Bundle/blob/441baa2c341ad6b7e61ed5ad31065c3a1005ba83/schema/behaviorlog.schema.json) |
| Agent Plugins manifest schema | 1.0.0 | 1.0.0 | The copy in `integrations/schemas/agent-plugin.schema.json` matches the published bytes. [Published schema](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json) |
| Agent Plugins MCP schema | 1.0.0 | 1.0.0 | The copy in `integrations/schemas/agent-mcp.schema.json` matches the published bytes. Cadence also validates the OpenAI auth extension separately. [Published schema](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json) |
| Impeccable design skill | Upstream tree at `1aedbcf5`, between 3.5.0 and 3.6.0, plus one local instruction | 3.9.1 in the 3.x series, 4.12.0 overall | All 86 original blobs match that upstream tree. Cadence subsequently added one design rule. Every newer tagged 3.x release removes 13 tracked paths. An exact release replacement would require file deletions. [Original tree](https://github.com/pbakaus/impeccable/tree/1aedbcf538e3fa6694ccbf00294cc18e59ba1f21/.agents/skills/impeccable) · [3.9.1 tree](https://github.com/pbakaus/impeccable/tree/skill-v3.9.1/.agents/skills/impeccable) · [4.12.0 release](https://github.com/pbakaus/impeccable/releases/tag/skill-v4.12.0) |
| modern-screenshot, bundled by Impeccable | 4.7.0 | 4.7.0 | The published `dist/index.js` and `.agents/skills/impeccable/scripts/modern-screenshot.umd.js` share SHA-256 `bb36665889124a0b6e15f16045265737449c3bdcf2712cdb08af3cfa01563e2b`. The skill serves this build at `live-server.mjs:1296`. [Published package](https://www.npmjs.com/package/modern-screenshot/v/4.7.0) |
| Puppeteer, optional Impeccable URL detector | Absent from root lockfile and module resolution | 25.19.0 | The optional URL scanner imports it at `.agents/skills/impeccable/scripts/detector/engines/browser/detect-url.mjs:101`. No installed version exists to upgrade. [Published package](https://www.npmjs.com/package/puppeteer/v/25.19.0) |
| htmlparser2, optional Impeccable static detector | Absent from root lockfile and module resolution | 12.0.0 | The static detector imports it at `.agents/skills/impeccable/scripts/detector/engines/static-html/detect-html.mjs:119`. A failed import selects text-only detection. Its other parser dependencies appear in the npm inventory. [Published package](https://www.npmjs.com/package/htmlparser2/v/12.0.0) |

The hosted MCP fixture bundles resolve their two runtime dependencies through `scripts/build-mcp-hosted-fixtures.mjs:12` and the npm lockfile. No additional remotely versioned CDN package was found in the tracked application JavaScript, HTML or styles. Cadence bundles provider logos as assets.

## Public static asset candidates

Seven of the 86 tracked media files examined have no filename reference in the tracked source. These files remain available to anyone who knows their public URL. External traffic and third-party links were not verified.

| Candidate | Evidence |
| --- | --- |
| `apps/marketing/public/cadent/images/e05.jpg`, `e09.jpg`, `e10.jpg` | The gallery addresses media by explicit filenames. Slots 05, 09 and 10 load video files and different JPEG posters at `apps/marketing/src/pages/cadent.astro:27`, 32 and 33. |
| `apps/marketing/public/brand/cadence-ui-behavior-row-capture.png`, `cadence-ui-timeline-capture.png` | The previous landing page referenced these captures. Commit `4ac95583` replaced it. The current landing page loads its hero through `apps/marketing/src/components/HeroVisual.astro:12`. |
| `public/brand/cadence-login-horses.png` | Both login surfaces load `cadence-logo.png` at `app/(auth)/login/page.tsx:48` and `AuthPageShell.tsx:11`. No tracked source names this illustration. |
| `public/brand/cadence-timeline-horse-lines-dots-mobile.png` | The mobile Timeline and the desktop asset allowlist reference `cadence-timeline-horse-lines-dots-mobile-right-18.png`. See `apps/desktop/src/timeline-screen.tsx:188` and `apps/desktop/vite.config.ts:17`. |

The scan covered public application and marketing media, Next image conventions, the MCP plugin logo and the avatar master. It excluded design explorations and QA screenshots. It checked literal filenames, inspected dynamic image paths and verified the framework icons and desktop asset allowlist.
