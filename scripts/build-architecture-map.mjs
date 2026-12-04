#!/usr/bin/env node
// Builds and validates Cadence's canonical machine-readable architecture map (`architecture-map.json`)
// from the curated high-level model (`config/architecture-model.json`) and live repository sources.
//
// Deterministic: no model, no network, no timestamps. Same inputs produce identical bytes.
//
//   node scripts/build-architecture-map.mjs build   generate and write architecture-map.json
//   node scripts/build-architecture-map.mjs check   validate curated model, live paths, schema & coverage

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL_PATH = "config/architecture-model.json";
const OUTPUT_PATH = "architecture-map.json";
const INTERACTION_REGISTRY_PATH = "interaction-registry.json";
const JOURNEY_INVENTORY_PATH = "docs/UX_JOURNEY_INVENTORY.md";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".astro",
  ".supabase",
  ".vercel",
  "dist",
  "coverage",
  "target",
  "gen",
]);

function normalizeRel(filePath) {
  return filePath.split(path.sep).join("/");
}

function walkRepoFiles(root, relativeDir) {
  const start = path.join(root, relativeDir);
  if (!fs.existsSync(start)) return [];
  const stat = fs.statSync(start);
  if (stat.isFile()) return [normalizeRel(relativeDir)];

  const results = [];
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile()) {
        const rel = normalizeRel(path.relative(root, path.join(current, entry.name)));
        if (/\.test\.[cm]?[jt]sx?$/.test(rel) || /\.spec\.[cm]?[jt]sx?$/.test(rel) || rel.endsWith(".d.ts")) {
          continue;
        }
        results.push(rel);
      }
    }
  }
  return results.sort();
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "__GLOBSTAR_SLASH__")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR_SLASH__/g, "(?:.+/)?")
    .replace(/__GLOBSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function expandGlobPattern(root, pattern) {
  const normalized = normalizeRel(pattern);
  if (!normalized.includes("*")) {
    const full = path.join(root, normalized);
    if (!fs.existsSync(full)) return [];
    const stat = fs.statSync(full);
    return stat.isDirectory() ? walkRepoFiles(root, normalized) : [normalized];
  }

  const staticPrefix = normalized.split("*")[0].replace(/\/$/, "");
  const baseDir = staticPrefix || ".";
  const candidates = walkRepoFiles(root, baseDir);
  const regex = globToRegExp(normalized);
  return candidates.filter((file) => regex.test(file));
}

function readText(root, relPath) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) return "";
  return fs.readFileSync(full, "utf8");
}

function classifyInternalLayer(file) {
  if (
    file.startsWith("components/") ||
    /^app\/(?:\(app\)|\(auth\)|\(legal\))\/.*\/page\.tsx$/.test(file) ||
    file === "app/layout.tsx" ||
    file === "app/page.tsx" ||
    file === "app/(app)/layout.tsx" ||
    file === "app/oauth/consent/page.tsx" ||
    /^apps\/desktop\/src\/(?:main|product|desktop-.*|.*-screen|onboarding-guide|local-database-controls)\.tsx?$/.test(file) ||
    file.startsWith("apps/marketing/src/pages/") ||
    file.startsWith("packages/mcp-views/src/")
  ) {
    return "ui";
  }

  if (
    file === "proxy.ts" ||
    file === "vercel.json" ||
    file === "lib/navigation.ts" ||
    /^app\/.*actions\.ts$/.test(file) ||
    file.startsWith("app/api/") ||
    file.startsWith("app/mcp/") ||
    file.startsWith("app/auth/") ||
    file.startsWith("app/oauth/") ||
    file.startsWith("app/.well-known/") ||
    file.startsWith("lib/mcp/") ||
    file.startsWith("lib/integrations/operations/") ||
    file.startsWith("lib/integrations/request-context") ||
    /-caller\.ts$/.test(file) ||
    file === "apps/desktop/src/local-actions.ts" ||
    file === "apps/desktop/src/local-store.ts" ||
    file === "apps/desktop/src/sync-engine.ts" ||
    file.startsWith("apps/desktop/src/account/") ||
    file === "apps/desktop/src-tauri/src/lib.rs" ||
    file === "apps/desktop/src-tauri/src/local_store/mod.rs"
  ) {
    return "bridge";
  }

  if (file.startsWith("packages/core/src/") || file.startsWith("lib/resolvers/")) {
    return "rules";
  }

  return "data";
}

function classifyFileSurface(root, file) {
  if (
    file.startsWith("app/mcp/") ||
    file.startsWith("lib/mcp/") ||
    file.startsWith("lib/integrations/operations/") ||
    file.startsWith("packages/mcp-views/") ||
    file.startsWith("packages/core/src/integration/") ||
    file.startsWith("integrations/")
  ) {
    return "mcp";
  }

  if (file.startsWith("apps/desktop/")) {
    return "mac";
  }

  if (file.startsWith("packages/core/")) {
    return "shared";
  }

  if (file.startsWith("components/")) {
    const content = readText(root, file);
    if (
      /from\s+["']next\//.test(content) ||
      /from\s+["']@\/app\//.test(content) ||
      /from\s+["']server-only["']/.test(content)
    ) {
      return "web";
    }
    return "shared";
  }

  return "web";
}

function moduleGroupDescriptor(file, internalLayer) {
  if (file.startsWith("components/")) {
    const area = file.split("/")[1] || "ui";
    return {
      key: `ui-components-${area}`,
      title: `${humanizeSegment(area)} UI components`,
      codeName: `components/${area}/*`,
      role: `React components powering the ${humanizeSegment(area).toLowerCase()} interface.`,
      kind: "input",
    };
  }
  if (file.startsWith("app/(app)/") && /actions\.ts$/.test(file)) {
    const area = file.split("/")[2] || "app";
    return {
      key: `bridge-actions-${area}`,
      title: `${humanizeSegment(area)} Server Actions`,
      codeName: `app/(app)/${area}/*actions.ts`,
      role: `Next.js Server Actions handling web form submissions for ${humanizeSegment(area).toLowerCase()}.`,
      kind: "gate",
    };
  }
  if (file.startsWith("app/(app)/") || file === "app/layout.tsx" || file === "app/page.tsx") {
    return {
      key: "ui-web-pages",
      title: "Authenticated app pages",
      codeName: "app/(app)/**/page.tsx",
      role: "Next.js App Router server pages rendering authenticated Cadence screens.",
      kind: "input",
    };
  }
  if (file.startsWith("app/(auth)/") || file.startsWith("app/(legal)/")) {
    return {
      key: "ui-public-auth-pages",
      title: "Sign-in & public legal pages",
      codeName: "app/(auth)/* + app/(legal)/*",
      role: "Login, Terms, Privacy, and Trust pages reachable before authentication.",
      kind: "input",
    };
  }
  if (file === "proxy.ts" || file === "lib/navigation.ts") {
    return {
      key: "bridge-request-proxy",
      title: "Request proxy & route guard",
      codeName: "proxy.ts + lib/navigation.ts",
      role: "Next.js request proxy enforcing authenticated session refresh and protected routes.",
      kind: "gate",
    };
  }
  if (file.startsWith("app/api/")) {
    const family = file.split("/")[2] || "api";
    if (["google-calendar", "outlook-calendar", "icloud-calendar", "hevy", "connectors"].includes(family)) {
      return {
        key: "bridge-api-connectors",
        title: "Calendar & Hevy API routes",
        codeName: "app/api/{*calendar*,hevy,connectors}/**",
        role: "HTTP routes connecting, refreshing, and reconciling external calendars and Hevy workouts.",
        kind: "gate",
      };
    }
    if (["advisor", "travel"].includes(family)) {
      return {
        key: "bridge-api-advisor-travel",
        title: "Advisor & travel API routes",
        codeName: "app/api/{advisor,travel}/**",
        role: "HTTP routes serving Daily Briefs, Chat turns, coach signals, and travel departure routes.",
        kind: "gate",
      };
    }
    if (["reminders", "occurrences", "push"].includes(family)) {
      return {
        key: "bridge-api-jobs-push",
        title: "Reminder, sync & push API routes",
        codeName: "app/api/{reminders,occurrences,push}/**",
        role: "Cron endpoints and browser Web Push subscription endpoints.",
        kind: "gate",
      };
    }
    return {
      key: "bridge-api-core",
      title: "App & account API routes",
      codeName: "app/api/{behaviors,export,auth,public}/**",
      role: "HTTP routes for exports, behavior data, auth helpers, and public health/trust checks.",
      kind: "gate",
    };
  }
  if (file.startsWith("app/mcp/") || file.startsWith("lib/mcp/")) {
    return {
      key: "bridge-mcp-transport",
      title: "MCP HTTP transport & app host",
      codeName: "app/mcp/route.ts + lib/mcp/*",
      role: "Validates browser origins and bearer tokens on /mcp and serves MCP tools and views.",
      kind: "gate",
    };
  }
  if (file.startsWith("lib/integrations/operations/")) {
    return {
      key: "bridge-mcp-dispatch",
      title: "Scoped operation dispatcher",
      codeName: "lib/integrations/operations/*",
      role: "Enforces OAuth scopes, rate limits, and idempotency keys for MCP reads and writes.",
      kind: "gate",
    };
  }
  if (file.startsWith("lib/integrations/")) {
    return {
      key: "bridge-sessionless-callers",
      title: "Per-user token callers",
      codeName: "lib/integrations/*-caller.ts",
      role: "Mints short-lived per-user JWTs so background jobs and MCP calls stay under Postgres RLS.",
      kind: "gate",
    };
  }
  if (file.startsWith("packages/mcp-views/")) {
    return {
      key: "ui-mcp-day-view",
      title: "Cadence day MCP App view",
      codeName: "packages/mcp-views/src/*",
      role: "Self-contained interactive HTML view rendered inside Claude and ChatGPT hosts.",
      kind: "output",
    };
  }
  if (file.startsWith("integrations/")) {
    return {
      key: "data-ai-plugins",
      title: "Claude & ChatGPT plugins",
      codeName: "integrations/{claude,chatgpt}-plugin + skills",
      role: "Plugin manifests and shared skill instructions installed in external AI clients.",
      kind: "output",
    };
  }
  if (file.startsWith("app/oauth/") || file.startsWith("app/.well-known/") || file.startsWith("app/auth/")) {
    return {
      key: "bridge-oauth-auth-routes",
      title: "Auth & OAuth 2.1 endpoints",
      codeName: "app/{auth,oauth,.well-known}/*",
      role: "Handles Supabase auth callbacks, OAuth discovery metadata, PKCE authorization, and token exchange.",
      kind: "gate",
    };
  }
  if (file.startsWith("lib/auth/") || file.startsWith("lib/services/oauth/")) {
    return {
      key: "data-auth-oauth-services",
      title: "Auth & OAuth server logic",
      codeName: "lib/auth/* + lib/services/oauth/*",
      role: "Validates JWT claims, manages email/Google/Apple sign-in, and issues hashed MCP tokens.",
      kind: "gate",
    };
  }
  if (file.startsWith("packages/core/src/resolvers/") || file.startsWith("lib/resolvers/")) {
    return {
      key: "rules-core-resolvers",
      title: "Pure domain resolvers",
      codeName: "packages/core/src/resolvers/*",
      role: "Zero-I/O, clock-injected decision rules for schedules, statuses, sync, travel, and analytics.",
      kind: "process",
    };
  }
  if (file.startsWith("packages/core/src/services/")) {
    return {
      key: "rules-core-planners",
      title: "Portable mutation planners",
      codeName: "packages/core/src/services/*",
      role: "Pure planning functions translating user edits into atomic write sets for Web and Mac.",
      kind: "process",
    };
  }
  if (file.startsWith("packages/core/src/integration/")) {
    return {
      key: "rules-mcp-contract",
      title: "MCP tool contract & schemas",
      codeName: "packages/core/src/integration/*",
      role: "Canonical MCP tool definitions, input/output schemas, scopes, and semantic contract version.",
      kind: "process",
    };
  }
  if (file.startsWith("packages/core/src/notices/") || file.startsWith("packages/core/src/advisor-avatar/")) {
    return {
      key: "rules-notices-assets",
      title: "Notices catalog & avatar rules",
      codeName: "packages/core/src/{notices,advisor-avatar}/*",
      role: "Canonical in-app status notices and deterministic advisor avatar state resolver.",
      kind: "output",
    };
  }
  if (file.startsWith("packages/core/src/")) {
    return {
      key: "rules-core-contracts",
      title: "Shared types & store contracts",
      codeName: "packages/core/src/{types,data-store,behavior-store}",
      role: "Shared TypeScript interfaces implemented by both hosted Supabase and Mac SQLite stores.",
      kind: "process",
    };
  }
  if (file.startsWith("lib/services/chat/")) {
    return {
      key: "data-chat-services",
      title: "Advisor Chat services",
      codeName: "lib/services/chat/*",
      role: "Orchestrates Chat turns, tool execution, confirmations, and undo state.",
      kind: "agent",
    };
  }
  if (file.startsWith("lib/services/")) {
    const base = path.basename(file);
    if (/^(?:connector-credentials|google-calendar-oauth)/.test(base)) {
      return {
        key: "data-credential-sealer",
        title: "Sealed credential vault (AES-256-GCM)",
        codeName: "lib/services/*credentials*.ts + google-calendar-oauth.ts",
        role: "Encrypts and decrypts external provider tokens in Node with authenticated associated data.",
        kind: "gate",
      };
    }
    if (/^(?:sequenzy|web-push|reminder)/.test(base)) {
      return {
        key: "data-reminder-delivery",
        title: "Reminder, email & push adapters",
        codeName: "lib/services/{reminder,sequenzy,web-push}.service.ts",
        role: "Claims due deliveries and dispatches browser Web Push and Sequenzy emails idempotently.",
        kind: "output",
      };
    }
    if (/^(?:travel|leave-reminder|place-)/.test(base)) {
      return {
        key: "data-travel-services",
        title: "Travel routing & leave services",
        codeName: "lib/services/{travel,leave-reminder,place}*.ts",
        role: "Fetches foreground and scheduled route durations and plans opt-in departure alerts.",
        kind: "process",
      };
    }
    if (/^(?:google-calendar|outlook-calendar|icloud-calendar|hevy|connector-)/.test(base)) {
      return {
        key: "data-connector-services",
        title: "Calendar & Hevy connector services",
        codeName: "lib/services/{*calendar*,hevy,connector-*}.ts",
        role: "Fetches read-only calendar events and reconciles opt-in Hevy workout completions.",
        kind: "process",
      };
    }
    if (/^(?:daily-brief|briefing|advisor|coach|agent-model)/.test(base)) {
      return {
        key: "data-advisor-model",
        title: "Daily Brief & model transport",
        codeName: "lib/services/{briefing,daily-brief,advisor,agent-model}*.ts",
        role: "Assembles bounded day context, invokes OpenAI/Anthropic via AI SDK, and validates output.",
        kind: "agent",
      };
    }
    if (/^(?:export|behaviorlog|zip)/.test(base)) {
      return {
        key: "data-portability-services",
        title: "Export, BehaviorLog & restore services",
        codeName: "lib/services/{export,behaviorlog-*}.service.ts",
        role: "Generates CSV/JSONL/JSON/BehaviorLog bundles and applies validated imports and restores.",
        kind: "output",
      };
    }
    if (/^(?:integration-|oauth)/.test(base)) {
      return {
        key: "data-integration-services",
        title: "MCP read & write services",
        codeName: "lib/services/integration-{read,write}.service.ts",
        role: "Executes RLS-scoped reads and confirmed edits on behalf of connected AI clients.",
        kind: "gate",
      };
    }
    return {
      key: "data-tracking-services",
      title: "Core tracking & account services",
      codeName: "lib/services/{behavior,occurrence,timeline,period,account}*.ts",
      role: "Coordinates repositories and pure core planners for Behaviors, Occurrences, Periods, and account settings.",
      kind: "process",
    };
  }
  if (file.startsWith("lib/db/")) {
    return {
      key: "data-repositories",
      title: "Database repositories & types",
      codeName: "lib/db/*",
      role: "Typed Supabase repository queries, paginated readers, and generated database types.",
      kind: "store",
    };
  }
  if (file.startsWith("lib/supabase/")) {
    return {
      key: "data-supabase-clients",
      title: "Supabase SSR & admin clients",
      codeName: "lib/supabase/*",
      role: "Cookie-backed server Supabase client for user RLS and isolated service-role client for jobs.",
      kind: "gate",
    };
  }
  if (file.startsWith("lib/cache/") || file.startsWith("lib/security/") || file.startsWith("lib/push/")) {
    return {
      key: "data-cache-security",
      title: "Cache, rate limits & push helpers",
      codeName: "lib/{cache,security,push}/*",
      role: "Per-process read cache, launch kill switches, rate limits, and Web Push helpers.",
      kind: "gate",
    };
  }
  if (file.startsWith("supabase/migrations/") || file === "supabase/config.toml") {
    return {
      key: "data-supabase-migrations",
      title: "Postgres schema & RLS migrations",
      codeName: "supabase/migrations/*.sql",
      role: "Immutable SQL migration history defining user tables, RLS policies, and atomic RPCs.",
      kind: "store",
    };
  }
  if (file.startsWith("apps/desktop/src-tauri/migrations/")) {
    return {
      key: "data-sqlite-migrations",
      title: "Mac SQLite schema migrations",
      codeName: "apps/desktop/src-tauri/migrations/*.sql",
      role: "Ordered local SQLite schema migrations powering offline storage and outbox persistence.",
      kind: "store",
    };
  }
  if (file.startsWith("apps/desktop/src-tauri/src/local_store/mod.rs") || file === "apps/desktop/src-tauri/src/lib.rs") {
    return {
      key: "bridge-tauri-ipc",
      title: "Rust Tauri IPC entrypoint",
      codeName: "src-tauri/src/{lib.rs,local_store/mod.rs}",
      role: "Single local_store IPC command routing all desktop reads and atomic transactions to SQLite.",
      kind: "gate",
    };
  }
  if (file === "apps/desktop/src-tauri/src/local_store/recovery.rs" || file === "apps/desktop/src-tauri/src/calendar_cache.rs") {
    return {
      key: "data-rust-recovery-cache",
      title: "Recovery backups & calendar cache",
      codeName: "src-tauri/src/{recovery.rs,calendar_cache.rs}",
      role: "Verifies local database repair backups and stores offline read-only calendar snapshots.",
      kind: "gate",
    };
  }
  if (file.startsWith("apps/desktop/src-tauri/src/")) {
    return {
      key: "data-rust-native",
      title: "Rust SQLite, Keychain & macOS bridge",
      codeName: "apps/desktop/src-tauri/src/**/*.rs",
      role: "Native macOS modules for SQLite transactions, sync apply, Keychain tokens, and notifications.",
      kind: "store",
    };
  }
  if (file === "apps/desktop/src/local-actions.ts" || file === "apps/desktop/src/local-store.ts") {
    return {
      key: "bridge-desktop-local-actions",
      title: "Mac local actions & IPC client",
      codeName: "apps/desktop/src/{local-actions,local-store}.ts",
      role: "Maps shared React UI actions to typed local_store Tauri IPC calls instead of web Server Actions.",
      kind: "gate",
    };
  }
  if (file === "apps/desktop/src/sync-engine.ts" || file.startsWith("apps/desktop/src/account/")) {
    return {
      key: "bridge-desktop-account-sync",
      title: "Desktop sync loop & auth client",
      codeName: "apps/desktop/src/{sync-engine.ts,account/*}",
      role: "Runs Supabase PKCE sign-in, Keychain session storage, and the three-way cloud sync loop.",
      kind: "gate",
    };
  }
  if (file.startsWith("apps/desktop/src/") && internalLayer === "ui") {
    return {
      key: "ui-desktop-screens",
      title: "Mac app shell & screens",
      codeName: "apps/desktop/src/*-screen.tsx",
      role: "Desktop screen wrappers mounting shared React components with local callbacks.",
      kind: "input",
    };
  }
  if (file.startsWith("apps/desktop/src/")) {
    return {
      key: "data-desktop-local-services",
      title: "Mac local TypeScript services",
      codeName: "apps/desktop/src/local-*.service.ts",
      role: "Local tracking, export, reminder, calendar cache, and travel adapters for Cadence for Mac.",
      kind: "process",
    };
  }
  if (file.startsWith("apps/marketing/src/pages/")) {
    return {
      key: "ui-marketing-pages",
      title: "Astro pages & machine-readable routes",
      codeName: "apps/marketing/src/pages/*",
      role: "Static landing, FAQ, examples, developer reference pages, and llms.txt / Markdown endpoints.",
      kind: "output",
    };
  }
  if (file.startsWith("apps/marketing/")) {
    return {
      key: "data-marketing-generators",
      title: "Marketing data & doc generators",
      codeName: "apps/marketing/{src/data,scripts}/*",
      role: "Generates developer-reference.json and sanitized BehaviorLog example bundles from core sources.",
      kind: "process",
    };
  }
  if (file === "vercel.json") {
    return {
      key: "bridge-vercel-crons",
      title: "Vercel cron schedule manifest",
      codeName: "vercel.json",
      role: "Declares the five production cron schedules invoking Cadence's background endpoints.",
      kind: "gate",
    };
  }
  return {
    key: `data-scripts-${internalLayer}`,
    title: "Verification & smoke scripts",
    codeName: file,
    role: "Contract verification and smoke scripts guarding this boundary.",
    kind: "gate",
  };
}

function humanizeSegment(segment) {
  return segment
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char, index) => (index === 0 ? char.toUpperCase() : char));
}

function extractRelativeImports(root, file) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return [];
  const content = readText(root, file);
  const imports = [];
  const pattern = /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*["']([^"']+)["']/g;
  for (const match of content.matchAll(pattern)) {
    imports.push(match[1]);
  }
  return imports;
}

function resolveImportToRepoPath(root, importer, specifier) {
  const clean = specifier.split("?")[0];
  let candidate = null;
  if (clean.startsWith("./") || clean.startsWith("../")) {
    candidate = normalizeRel(path.join(path.dirname(importer), clean));
  } else if (clean.startsWith("@/")) {
    candidate = clean.slice(2);
  } else if (clean.startsWith("@cadence/core/")) {
    candidate = `packages/core/src/${clean.slice("@cadence/core/".length)}`;
  } else {
    return null;
  }

  const attempts = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.mjs`,
    `${candidate}.js`,
    `${candidate}/index.ts`,
    `${candidate}/index.tsx`,
  ];
  for (const attempt of attempts) {
    const full = path.join(root, attempt);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return normalizeRel(attempt);
    }
  }
  return null;
}

function buildBlockInternals(root, block, interactionsByFile) {
  const fileSet = new Set();
  for (const pattern of block.scanRules?.include ?? []) {
    for (const file of expandGlobPattern(root, pattern)) {
      fileSet.add(file);
    }
  }
  for (const evPath of block.evidencePaths ?? []) {
    const full = path.join(root, evPath);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      fileSet.add(normalizeRel(evPath));
    }
  }

  const files = [...fileSet].sort();
  const groupMap = new Map();
  const fileToNodeId = new Map();

  for (const file of files) {
    const internalLayer = classifyInternalLayer(file);
    const desc = moduleGroupDescriptor(file, internalLayer);
    const nodeId = `${block.id}::${desc.key}`;
    if (!groupMap.has(nodeId)) {
      groupMap.set(nodeId, {
        id: nodeId,
        parentBlockId: block.id,
        title: desc.title,
        codeName: desc.codeName,
        role: desc.role,
        layer: internalLayer,
        kind: desc.kind,
        surfacesSet: new Set(),
        files: [],
        interactionIdsSet: new Set(),
      });
    }
    const group = groupMap.get(nodeId);
    group.files.push(file);
    group.surfacesSet.add(classifyFileSurface(root, file));
    for (const intId of interactionsByFile.get(file) ?? []) {
      group.interactionIdsSet.add(intId);
    }
    fileToNodeId.set(file, nodeId);
  }

  const layerRank = { ui: 0, bridge: 1, rules: 2, data: 3 };
  const nodes = [...groupMap.values()]
    .map((group) => {
      const sortedFiles = [...new Set(group.files)].sort();
      const sortedSurfaces = [...group.surfacesSet].sort();
      const sortedInts = [...group.interactionIdsSet].sort();
      return {
        id: group.id,
        parentBlockId: group.parentBlockId,
        title: group.title,
        codeName: group.codeName,
        role: group.role,
        layer: group.layer,
        kind: group.kind,
        surfaces: sortedSurfaces.length > 0 ? sortedSurfaces : block.surfaces,
        fileCount: sortedFiles.length,
        files: sortedFiles.slice(0, 40),
        interactionIds: sortedInts,
      };
    })
    .sort((a, b) => layerRank[a.layer] - layerRank[b.layer] || a.id.localeCompare(b.id));

  // Derive real internal edges from TypeScript imports within this block.
  const edgeMap = new Map();
  for (const file of files) {
    const sourceId = fileToNodeId.get(file);
    if (!sourceId) continue;
    for (const spec of extractRelativeImports(root, file)) {
      const resolved = resolveImportToRepoPath(root, file, spec);
      if (!resolved) continue;
      const targetId = fileToNodeId.get(resolved);
      if (!targetId || targetId === sourceId) continue;
      const key = `${sourceId}->${targetId}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, { source: sourceId, target: targetId, count: 0 });
      }
      edgeMap.get(key).count += 1;
    }
  }

  // Ensure multi-layer blocks without direct TS imports (e.g. TS -> Rust IPC or SQL migrations)
  // still show clean layer progression edges.
  const nodesByLayer = new Map();
  for (const node of nodes) {
    if (!nodesByLayer.has(node.layer)) nodesByLayer.set(node.layer, []);
    nodesByLayer.get(node.layer).push(node);
  }

  const presentLayers = ["ui", "bridge", "rules", "data"].filter((l) => nodesByLayer.has(l));
  const nodeHasEdge = new Set();
  for (const e of edgeMap.values()) {
    nodeHasEdge.add(e.source);
    nodeHasEdge.add(e.target);
  }

  for (let i = 0; i < presentLayers.length - 1; i += 1) {
    const upperNodes = nodesByLayer.get(presentLayers[i]);
    const lowerNodes = nodesByLayer.get(presentLayers[i + 1]);
    for (const u of upperNodes) {
      const hasDown = [...edgeMap.values()].some((e) => e.source === u.id && lowerNodes.some((l) => l.id === e.target));
      if (!hasDown && (!nodeHasEdge.has(u.id) || lowerNodes.some((l) => !nodeHasEdge.has(l.id)))) {
        const target = lowerNodes[0];
        const key = `${u.id}->${target.id}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, { source: u.id, target: target.id, count: 0, syntheticLayerHandoff: true });
        }
      }
    }
    for (const l of lowerNodes) {
      const hasIn = [...edgeMap.values()].some((e) => e.target === l.id);
      if (!hasIn) {
        const source = upperNodes[0];
        const key = `${source.id}->${l.id}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, { source: source.id, target: l.id, count: 0, syntheticLayerHandoff: true });
        }
      }
    }
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  const handledPairs = new Set();

  const sortedEdgeValues = [...edgeMap.values()].sort((a, b) =>
    `${a.source}->${a.target}`.localeCompare(`${b.source}->${b.target}`),
  );

  for (const entry of sortedEdgeValues) {
    const pairKey = [entry.source, entry.target].sort().join("<->");
    const reverseKey = `${entry.target}->${entry.source}`;
    const isBidi = edgeMap.has(reverseKey);
    const srcNode = nodeById.get(entry.source);
    const tgtNode = nodeById.get(entry.target);
    const goingUp = layerRank[tgtNode.layer] < layerRank[srcNode.layer];

    const edgeId = `${block.id}::edge::${entry.source.split("::")[1]}__${entry.target.split("::")[1]}`;
    const label = entry.syntheticLayerHandoff
      ? layerHandoffLabel(srcNode.layer, tgtNode.layer)
      : goingUp
        ? `Feeds back (${entry.count} ${entry.count === 1 ? "import" : "imports"})`
        : `Calls (${entry.count} ${entry.count === 1 ? "import" : "imports"})`;

    const edgeObj = {
      id: edgeId,
      source: entry.source,
      target: entry.target,
      label,
      codeLabel: entry.syntheticLayerHandoff
        ? `${srcNode.layer} → ${tgtNode.layer}`
        : `${entry.count} direct TS ${entry.count === 1 ? "import" : "imports"}`,
      kind: goingUp ? "feedback" : "data",
    };

    if (isBidi) {
      edgeObj.bidirectionalGroup = `${block.id}::bidi::${pairKey}`;
      edgeObj.lane = handledPairs.has(pairKey) ? "inbound" : "outbound";
      handledPairs.add(pairKey);
    }

    edges.push(edgeObj);
  }

  return {
    totalFiles: files.length,
    nodes,
    edges,
    fileToNodeId,
  };
}

function layerHandoffLabel(fromLayer, toLayer) {
  if (fromLayer === "ui" && toLayer === "bridge") return "Triggers actions & requests";
  if (fromLayer === "bridge" && toLayer === "rules") return "Applies pure rules";
  if (fromLayer === "bridge" && toLayer === "data") return "Reads & persists data";
  if (fromLayer === "rules" && toLayer === "data") return "Produces write plan for storage";
  return "Connects to layer";
}

function parseJourneys(root) {
  const text = readText(root, JOURNEY_INVENTORY_PATH);
  if (!text) return [];
  const rows = [...text.matchAll(/^\| (J\d{2}) \| ([^|]+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm)];
  return rows.map(([, id, title, personas, entryPoint, successCriteria]) => ({
    id: id.trim(),
    title: title.trim(),
    personas: personas
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
    entryPoint: entryPoint.trim(),
    successCriteria: successCriteria.trim(),
  }));
}

function mapFileToPrimaryBlock(file, blockFileMaps, fallbackBlockId) {
  // Prefer the most specific feature/domain block over generic web-app/server-services when a file
  // appears in multiple scan rules.
  const priorityOrder = [
    "timeline-and-marks",
    "behaviors-and-review",
    "daily-brief-and-advisor",
    "feeds-and-travel",
    "account-sync",
    "ai-clients-mcp",
    "marketing-site",
    "auth-and-oauth",
    "background-jobs",
    "desktop-sqlite",
    "desktop-local-engine",
    "desktop-app",
    "core-resolvers",
    "external-connectors",
    "supabase-postgres",
    "server-services",
    "web-app",
  ];
  for (const blockId of priorityOrder) {
    const fileMap = blockFileMaps.get(blockId);
    if (fileMap?.has(file)) {
      return { blockId, subNodeId: fileMap.get(file) };
    }
  }
  // Heuristic path fallback for files outside scanRules
  if (file.startsWith("apps/marketing/")) return { blockId: "marketing-site", subNodeId: null };
  if (file.startsWith("apps/desktop/src-tauri/")) return { blockId: "desktop-sqlite", subNodeId: null };
  if (file.startsWith("apps/desktop/")) return { blockId: "desktop-app", subNodeId: null };
  if (file.startsWith("packages/mcp-views/") || file.startsWith("lib/mcp/") || file.startsWith("app/mcp/")) {
    return { blockId: "ai-clients-mcp", subNodeId: null };
  }
  if (file.startsWith("packages/core/")) return { blockId: "core-resolvers", subNodeId: null };
  if (file.startsWith("lib/db/") || file.startsWith("supabase/")) return { blockId: "supabase-postgres", subNodeId: null };
  if (file.startsWith("lib/auth/") || file.startsWith("app/oauth/") || file.startsWith("app/auth/")) {
    return { blockId: "auth-and-oauth", subNodeId: null };
  }
  if (file.startsWith("lib/services/")) return { blockId: "server-services", subNodeId: null };
  if (file.startsWith("app/")) return { blockId: "web-app", subNodeId: null };
  return { blockId: fallbackBlockId, subNodeId: null };
}

function buildStepTrace(blockHits, blocksById, edges, layerOrderById, fallbackBlockId) {
  const orderedBlockIds = [...blockHits.keys()];
  if (orderedBlockIds.length === 0) {
    orderedBlockIds.push(fallbackBlockId);
  }
  orderedBlockIds.sort((a, b) => {
    const la = layerOrderById.get(blocksById.get(a)?.layer) ?? 99;
    const lb = layerOrderById.get(blocksById.get(b)?.layer) ?? 99;
    return la - lb || a.localeCompare(b);
  });

  const steps = [];
  for (let i = 0; i < orderedBlockIds.length; i += 1) {
    const blockId = orderedBlockIds[i];
    const block = blocksById.get(blockId);
    const hit = blockHits.get(blockId) ?? { files: new Set(), subNodeIds: new Set(), controls: new Set() };
    let edgeId = null;
    if (i > 0) {
      const prevId = orderedBlockIds[i - 1];
      const match = edges.find(
        (e) =>
          (e.source === prevId && e.target === blockId) ||
          (e.source === blockId && e.target === prevId),
      );
      if (match) edgeId = match.id;
    }

    const controlsList = [...hit.controls].slice(0, 3);
    const caption =
      controlsList.length > 0
        ? `${block.role} Key controls here: ${controlsList.join(", ")}.`
        : block.role;

    steps.push({
      blockId,
      edgeId,
      subNodeId: [...hit.subNodeIds].sort()[0] ?? null,
      title: block.title,
      caption,
      codeNote: block.codeName,
      evidencePaths: [...hit.files].sort().slice(0, 8),
    });
  }
  return steps;
}

function extractLiveMetrics(root) {
  const syncText = readText(root, "packages/core/src/resolvers/account-sync.resolver.ts");
  const syncMatch = /ACCOUNT_SYNC_CONTRACT\s*=\s*(\d+)/.exec(syncText);
  const mcpVersionText = readText(root, "packages/core/src/integration/version.ts");
  const mcpMatch = /INTEGRATION_CONTRACT_VERSION\s*=\s*"([^"]+)"/.exec(mcpVersionText);
  const vercelText = readText(root, "vercel.json");
  const vercelJson = vercelText ? JSON.parse(vercelText) : { crons: [] };

  const countFiles = (dir, ext) => {
    const full = path.join(root, dir);
    if (!fs.existsSync(full)) return 0;
    return fs.readdirSync(full).filter((f) => f.endsWith(ext) && !f.includes(".test.")).length;
  };

  return {
    coreResolvers: countFiles("packages/core/src/resolvers", ".ts"),
    coreServices: countFiles("packages/core/src/services", ".ts"),
    serverServices: walkRepoFiles(root, "lib/services").filter((f) => f.endsWith(".ts")).length,
    supabaseMigrations: countFiles("supabase/migrations", ".sql"),
    sqliteMigrations: countFiles("apps/desktop/src-tauri/migrations", ".sql"),
    accountSyncContract: syncMatch ? Number(syncMatch[1]) : null,
    mcpContractVersion: mcpMatch ? mcpMatch[1] : null,
    scheduledCrons: Array.isArray(vercelJson.crons) ? vercelJson.crons.length : 0,
  };
}

export function generateArchitectureMap(root = DEFAULT_ROOT) {
  const model = JSON.parse(readText(root, MODEL_PATH));
  const registry = JSON.parse(readText(root, INTERACTION_REGISTRY_PATH));
  const journeys = parseJourneys(root);

  const interactionsByFile = new Map();
  for (const interaction of registry.interactions ?? []) {
    for (const rawRef of interaction.implementation ?? []) {
      const file = normalizeRel(String(rawRef).split("#")[0]);
      if (!interactionsByFile.has(file)) interactionsByFile.set(file, new Set());
      interactionsByFile.get(file).add(interaction.id);
    }
  }

  const blockInternals = {};
  const blockFileMaps = new Map();
  const blocksEnriched = [];

  for (const block of model.blocks) {
    const internals = buildBlockInternals(root, block, interactionsByFile);
    blockFileMaps.set(block.id, internals.fileToNodeId);
    blockInternals[block.id] = {
      blockId: block.id,
      totalFiles: internals.totalFiles,
      nodes: internals.nodes,
      edges: internals.edges,
    };

    const blockInteractionIds = new Set();
    for (const node of internals.nodes) {
      for (const id of node.interactionIds) blockInteractionIds.add(id);
    }

    blocksEnriched.push({
      id: block.id,
      title: block.title,
      codeName: block.codeName,
      role: block.role,
      layer: block.layer,
      kind: block.kind,
      surfaces: block.surfaces,
      evidencePaths: block.evidencePaths,
      coupledEdits: block.coupledEdits ?? [],
      tags: block.tags ?? [],
      stats: {
        fileCount: internals.totalFiles,
        moduleCount: internals.nodes.length,
        interactionCount: blockInteractionIds.size,
      },
    });
  }

  const blocksById = new Map(blocksEnriched.map((b) => [b.id, b]));
  const layerOrderById = new Map(model.layers.map((l) => [l.id, l.order]));

  // Map feature -> area
  const featureToArea = new Map();
  for (const area of model.userFlowAreas) {
    for (const featureId of area.features) {
      featureToArea.set(featureId, area);
    }
  }

  const registryFeaturesById = new Map((registry.features ?? []).map((f) => [f.id, f]));
  const interactionsByFeature = new Map();
  const interactionsByJourney = new Map();

  for (const interaction of registry.interactions ?? []) {
    if (!interactionsByFeature.has(interaction.feature)) {
      interactionsByFeature.set(interaction.feature, []);
    }
    interactionsByFeature.get(interaction.feature).push(interaction);

    for (const journeyId of interaction.journeys ?? []) {
      if (!interactionsByJourney.has(journeyId)) interactionsByJourney.set(journeyId, []);
      interactionsByJourney.get(journeyId).push(interaction);
    }
  }

  const formatInteraction = (item, fallbackBlockId) => {
    const files = [...new Set((item.implementation ?? []).map((ref) => normalizeRel(String(ref).split("#")[0])))].sort();
    const mappedBlocks = new Set();
    for (const file of files) {
      mappedBlocks.add(mapFileToPrimaryBlock(file, blockFileMaps, fallbackBlockId).blockId);
    }
    const triggers = (item.triggers ?? [])
      .map((t) => (typeof t === "string" ? t : t.control || t.kind || ""))
      .filter(Boolean);

    const platforms = [];
    for (const key of ["web", "desktop", "marketing", "mobile"]) {
      const entry = item.platforms?.[key];
      if (entry && entry.applicability !== "not_applicable" && entry.status !== "not_applicable") {
        platforms.push(key === "desktop" ? "mac" : key);
      }
    }

    return {
      id: item.id,
      name: item.name,
      feature: item.feature,
      intent: item.intent,
      routes: item.routes ?? [],
      journeys: item.journeys ?? [],
      triggers,
      risk: item.risk ?? "safe",
      confirmation: item.confirmation ?? "none",
      platforms,
      blockIds: [...mappedBlocks].sort(),
      implementationPaths: files,
    };
  };

  const interactionsById = {};

  // Build comprehensive Feature User Flows (all 39 features)
  const featureFlows = [];
  for (const area of model.userFlowAreas) {
    for (const featureId of area.features) {
      const featureMeta = registryFeaturesById.get(featureId);
      const rawInteractions = (interactionsByFeature.get(featureId) ?? []).sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      if (!featureMeta && rawInteractions.length === 0) continue;

      const blockHits = new Map();
      const interactionIds = [];
      const surfacesSet = new Set();
      for (const item of rawInteractions) {
        const formatted = formatInteraction(item, area.primaryBlock);
        interactionsById[formatted.id] = formatted;
        interactionIds.push(formatted.id);
        for (const s of formatted.platforms) surfacesSet.add(s);
        for (const file of formatted.implementationPaths) {
          const mapped = mapFileToPrimaryBlock(file, blockFileMaps, area.primaryBlock);
          if (!blockHits.has(mapped.blockId)) {
            blockHits.set(mapped.blockId, { files: new Set(), subNodeIds: new Set(), controls: new Set() });
          }
          const hit = blockHits.get(mapped.blockId);
          hit.files.add(file);
          if (mapped.subNodeId) hit.subNodeIds.add(mapped.subNodeId);
          for (const trig of formatted.triggers) hit.controls.add(trig);
        }
      }

      if (!blockHits.has(area.primaryBlock) && blockHits.size === 0) {
        blockHits.set(area.primaryBlock, { files: new Set(), subNodeIds: new Set(), controls: new Set() });
      }

      const steps = buildStepTrace(blockHits, blocksById, model.edges, layerOrderById, area.primaryBlock);
      const surfaces = [...surfacesSet].sort();

      featureFlows.push({
        id: `uf-${featureId}`,
        kind: "feature",
        featureId,
        areaId: area.id,
        areaTitle: area.title,
        title: featureMeta?.name ?? humanizeSegment(featureId),
        subtitle: featureMeta?.meaning ?? area.explanation,
        specRef: featureMeta?.spec ?? null,
        surfaces: surfaces.length > 0 ? surfaces : ["web"],
        interactionCount: interactionIds.length,
        interactionIds,
        steps,
      });
    }
  }

  // Build Journey User Flows (J01–J29 from UX_JOURNEY_INVENTORY.md)
  const journeyFlows = journeys.map((journey) => {
    const rawInteractions = (interactionsByJourney.get(journey.id) ?? []).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const blockHits = new Map();
    const interactionIds = [];
    const surfacesSet = new Set();
    let fallbackBlock = "web-app";
    for (const item of rawInteractions) {
      const area = featureToArea.get(item.feature);
      const fallback = area?.primaryBlock ?? "timeline-and-marks";
      const formatted = interactionsById[item.id] ?? formatInteraction(item, fallback);
      interactionsById[formatted.id] = formatted;
      interactionIds.push(formatted.id);
      if (interactionIds.length === 1 && formatted.blockIds[0]) fallbackBlock = formatted.blockIds[0];
      for (const s of formatted.platforms) surfacesSet.add(s);
      for (const file of formatted.implementationPaths) {
        const mapped = mapFileToPrimaryBlock(file, blockFileMaps, fallback);
        if (!blockHits.has(mapped.blockId)) {
          blockHits.set(mapped.blockId, { files: new Set(), subNodeIds: new Set(), controls: new Set() });
        }
        const hit = blockHits.get(mapped.blockId);
        hit.files.add(file);
        if (mapped.subNodeId) hit.subNodeIds.add(mapped.subNodeId);
        for (const trig of formatted.triggers) hit.controls.add(trig);
      }
    }

    const steps = buildStepTrace(blockHits, blocksById, model.edges, layerOrderById, fallbackBlock);
    const surfaces = [...surfacesSet].sort();

    return {
      id: `journey-${journey.id.toLowerCase()}`,
      kind: "journey",
      journeyId: journey.id,
      areaId: "journeys",
      areaTitle: "End-to-end UX journeys",
      title: `${journey.id}: ${journey.title}`,
      subtitle: journey.successCriteria,
      personas: journey.personas,
      entryPoint: journey.entryPoint,
      surfaces: surfaces.length > 0 ? surfaces : ["web"],
      interactionCount: interactionIds.length,
      interactionIds,
      steps,
    };
  });

  const sortedInteractionsById = Object.fromEntries(
    Object.keys(interactionsById)
      .sort()
      .map((id) => [id, interactionsById[id]]),
  );

  const liveMetrics = extractLiveMetrics(root);

  return {
    schemaVersion: model.schemaVersion,
    revision: model.revision,
    generatedBy: "scripts/build-architecture-map.mjs",
    sources: [MODEL_PATH, INTERACTION_REGISTRY_PATH, JOURNEY_INVENTORY_PATH, "vercel.json"],
    product: model.product,
    metrics: {
      ...liveMetrics,
      blocks: blocksEnriched.length,
      edges: model.edges.length,
      userFeatureFlows: featureFlows.length,
      userJourneys: journeyFlows.length,
      indexedInteractions: Object.keys(sortedInteractionsById).length,
      systemFlows: model.systemFlows.length,
    },
    contextLayers: model.contextLayers,
    layers: model.layers,
    internalLayers: model.internalLayers,
    context: model.context,
    blocks: blocksEnriched,
    edges: model.edges,
    internals: blockInternals,
    userFlowAreas: model.userFlowAreas.map((area) => ({
      id: area.id,
      title: area.title,
      explanation: area.explanation,
      primaryBlock: area.primaryBlock,
      featureCount: area.features.length,
    })),
    interactionsById: sortedInteractionsById,
    userFlows: featureFlows,
    journeys: journeyFlows,
    systemFlows: model.systemFlows,
  };
}

export function validateArchitectureMap(map, root = DEFAULT_ROOT) {
  const errors = [];
  const assert = (cond, msg) => {
    if (!cond) errors.push(msg);
  };

  assert(map && typeof map === "object", "Architecture map must be a JSON object.");
  assert(map.schemaVersion === 1, `Expected schemaVersion 1, got ${String(map.schemaVersion)}.`);
  assert(Array.isArray(map.layers) && map.layers.length === 5, "Expected exactly 5 plain-English architectural layers.");
  assert(Array.isArray(map.internalLayers) && map.internalLayers.length === 4, "Expected exactly 4 internal Altitude-2 layers.");
  assert(Array.isArray(map.blocks) && map.blocks.length > 0, "Expected non-empty Altitude-1 blocks.");

  const layerIds = new Set(map.layers.map((l) => l.id));
  const internalLayerIds = new Set(map.internalLayers.map((l) => l.id));
  const contextLayerIds = new Set((map.contextLayers ?? []).map((l) => l.id));

  // Verify every curated file path exists
  const checkPathExists = (relPath, owner) => {
    const clean = normalizeRel(String(relPath).split("#")[0]);
    const full = path.join(root, clean);
    assert(fs.existsSync(full), `${owner}: cited path does not exist: ${clean}`);
  };

  // Context view checks
  const ctxNodeIds = new Set();
  for (const node of map.context?.nodes ?? []) {
    assert(!ctxNodeIds.has(node.id), `Duplicate context node id: ${node.id}`);
    ctxNodeIds.add(node.id);
    assert(contextLayerIds.has(node.layer), `Context node ${node.id} references unknown layer ${node.layer}`);
    for (const p of node.evidencePaths ?? []) checkPathExists(p, `context node ${node.id}`);
  }
  validateEdgeSet(map.context?.edges ?? [], ctxNodeIds, "context", assert, checkPathExists);

  // Altitude-1 blocks & edges checks
  const blockIds = new Set();
  for (const block of map.blocks) {
    assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(block.id), `Block id must be kebab-case: ${block.id}`);
    assert(!blockIds.has(block.id), `Duplicate block id: ${block.id}`);
    blockIds.add(block.id);
    assert(layerIds.has(block.layer), `Block ${block.id} references unknown layer ${block.layer}`);
    assert(block.evidencePaths.length > 0, `Block ${block.id} must cite at least one evidencePath.`);
    for (const p of block.evidencePaths) checkPathExists(p, `block ${block.id}`);
    for (const rule of block.coupledEdits ?? []) {
      for (const p of rule.mustAlsoUpdate ?? []) checkPathExists(p, `coupledEdit on ${block.id}`);
    }

    const internal = map.internals?.[block.id];
    assert(Boolean(internal) && Array.isArray(internal.nodes) && internal.nodes.length > 0, `Block ${block.id} must have auto-extracted Altitude-2 internal modules.`);
    if (internal) {
      const subNodeIds = new Set();
      for (const sub of internal.nodes) {
        assert(!subNodeIds.has(sub.id), `Duplicate internal node id: ${sub.id}`);
        subNodeIds.add(sub.id);
        assert(internalLayerIds.has(sub.layer), `Internal node ${sub.id} references unknown layer ${sub.layer}`);
        for (const f of sub.files ?? []) checkPathExists(f, `internal node ${sub.id}`);
      }
      validateEdgeSet(internal.edges ?? [], subNodeIds, `internals:${block.id}`, assert, () => {});
    }
  }

  const alt1EdgeIds = validateEdgeSet(map.edges ?? [], blockIds, "altitude-1", assert, checkPathExists);

  // System flows checks
  const systemFlowIds = new Set();
  for (const flow of map.systemFlows ?? []) {
    assert(!systemFlowIds.has(flow.id), `Duplicate system flow id: ${flow.id}`);
    systemFlowIds.add(flow.id);
    assert(Array.isArray(flow.steps) && flow.steps.length >= 2, `System flow ${flow.id} needs at least 2 steps.`);
    for (const step of flow.steps ?? []) {
      assert(blockIds.has(step.blockId), `System flow ${flow.id} references unknown block ${step.blockId}`);
      if (step.edgeId) {
        assert(alt1EdgeIds.has(step.edgeId), `System flow ${flow.id} references unknown edge ${step.edgeId}`);
      }
      for (const p of step.evidencePaths ?? []) checkPathExists(p, `system flow ${flow.id}`);
    }
  }

  // User flow completeness against live interaction-registry.json
  const registry = JSON.parse(readText(root, INTERACTION_REGISTRY_PATH));
  const indexedFeatures = new Set((map.userFlows ?? []).map((f) => f.featureId));
  const indexedInteractions = new Set(Object.keys(map.interactionsById ?? {}));
  const flowReferencedInteractions = new Set(
    (map.userFlows ?? []).flatMap((f) => f.interactionIds ?? []),
  );

  for (const feature of registry.features ?? []) {
    assert(
      indexedFeatures.has(feature.id),
      `interaction-registry.json feature "${feature.id}" is missing from userFlowAreas in ${MODEL_PATH}.`,
    );
  }
  for (const interaction of registry.interactions ?? []) {
    assert(
      indexedInteractions.has(interaction.id) && flowReferencedInteractions.has(interaction.id),
      `interaction-registry.json interaction "${interaction.id}" (feature "${interaction.feature}") was not indexed.`,
    );
  }

  return { ok: errors.length === 0, errors };
}

function validateEdgeSet(edges, validNodeIds, scope, assert, checkPathExists) {
  const edgeIds = new Set();
  const bidiGroups = new Map();

  for (const edge of edges) {
    assert(!edgeIds.has(edge.id), `[${scope}] Duplicate edge id: ${edge.id}`);
    edgeIds.add(edge.id);
    assert(validNodeIds.has(edge.source), `[${scope}] Edge ${edge.id} references unknown source ${edge.source}`);
    assert(validNodeIds.has(edge.target), `[${scope}] Edge ${edge.id} references unknown target ${edge.target}`);
    assert(edge.source !== edge.target, `[${scope}] Edge ${edge.id} cannot be a self-loop.`);
    for (const p of edge.evidencePaths ?? []) checkPathExists(p, `[${scope}] edge ${edge.id}`);

    if (edge.bidirectionalGroup) {
      if (!bidiGroups.has(edge.bidirectionalGroup)) bidiGroups.set(edge.bidirectionalGroup, []);
      bidiGroups.get(edge.bidirectionalGroup).push(edge);
    }
  }

  for (const [groupId, groupEdges] of bidiGroups.entries()) {
    assert(
      groupEdges.length === 2,
      `[${scope}] bidirectionalGroup "${groupId}" must have exactly 2 directional edges (found ${groupEdges.length}).`,
    );
    if (groupEdges.length === 2) {
      const [a, b] = groupEdges;
      const lanes = new Set([a.lane, b.lane]);
      assert(
        lanes.has("outbound") && lanes.has("inbound"),
        `[${scope}] bidirectionalGroup "${groupId}" must declare one "outbound" and one "inbound" lane.`,
      );
      assert(
        a.source === b.target && a.target === b.source,
        `[${scope}] bidirectionalGroup "${groupId}" edges must connect opposite directions (${a.source}->${a.target} vs ${b.source}->${b.target}).`,
      );
    }
  }

  return edgeIds;
}

function main() {
  const mode = process.argv[2] ?? "check";
  const map = generateArchitectureMap(DEFAULT_ROOT);
  const validation = validateArchitectureMap(map, DEFAULT_ROOT);

  if (!validation.ok) {
    console.error(`architecture-map validation failed with ${validation.errors.length} issue(s):`);
    for (const err of validation.errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }

  const serialized = `${JSON.stringify(map, null, 2)}\n`;
  const outputAbsolute = path.join(DEFAULT_ROOT, OUTPUT_PATH);

  if (mode === "build") {
    fs.writeFileSync(outputAbsolute, serialized, "utf8");
    console.log(
      `Wrote ${OUTPUT_PATH} (${map.metrics.blocks} blocks, ${map.metrics.edges} edges, ${map.metrics.userFeatureFlows} user feature flows, ${map.metrics.userJourneys} journeys, ${map.metrics.indexedInteractions} interactions, ${map.metrics.systemFlows} system flows).`,
    );
    return;
  }

  if (mode === "check") {
    if (fs.existsSync(outputAbsolute)) {
      let existing;
      try {
        existing = JSON.parse(fs.readFileSync(outputAbsolute, "utf8"));
      } catch (err) {
        console.error(`${OUTPUT_PATH} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      const existingCheck = validateArchitectureMap(existing, DEFAULT_ROOT);
      if (!existingCheck.ok) {
        console.error(`${OUTPUT_PATH} on disk failed validation:`);
        for (const err of existingCheck.errors) console.error(`- ${err}`);
        process.exit(1);
      }
    }
    console.log(
      `arch:check passed (${map.metrics.blocks} blocks, ${map.metrics.edges} edges, ${map.metrics.indexedInteractions} interactions across ${map.metrics.userFeatureFlows} features & ${map.metrics.userJourneys} journeys, ${map.metrics.systemFlows} system flows).`,
    );
    return;
  }

  console.error(`Unknown mode: ${mode}. Use "build" or "check".`);
  process.exit(1);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
