import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const failures = [];
const notes = [];

function assert(condition, message) {
  if (!condition) failures.push(message);
}

function filePath(relativePath) {
  return path.join(root, relativePath);
}

function exists(relativePath) {
  return fs.existsSync(filePath(relativePath));
}

function read(relativePath) {
  const absolutePath = filePath(relativePath);
  if (!fs.existsSync(absolutePath)) return "";
  return fs.readFileSync(absolutePath, "utf8");
}

function walk(relativePath) {
  const start = filePath(relativePath);
  if (!fs.existsSync(start)) return [];
  const results = [];
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    const stat = fs.statSync(current);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(current)) {
        if (["node_modules", ".git", ".next", ".supabase"].includes(child)) continue;
        stack.push(path.join(current, child));
      }
    } else {
      results.push(path.relative(root, current));
    }
  }
  return results.sort();
}

const resolverRegistry = [
  { domain: "time helper and effective time", resolver: "packages/core/src/resolvers/time.resolver.ts", test: "tests/time.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "per-day moves", resolver: "packages/core/src/resolvers/move.resolver.ts", test: "tests/move.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "day load", resolver: "packages/core/src/resolvers/day-load.resolver.ts", test: "tests/day-load.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "daily calendar busy-load rollup", resolver: "packages/core/src/resolvers/calendar-load.resolver.ts", test: "tests/calendar-load.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "Behavior end and pause", resolver: "packages/core/src/resolvers/behavior-run.resolver.ts", test: "tests/behavior-run.resolver.test.ts", source: "docs/RECURRENCE_RULES.md" },
  { domain: "adherence review range and rows", resolver: "packages/core/src/resolvers/adherence-review.resolver.ts", test: "tests/adherence-review.resolver.test.ts", source: "docs/MCP_CONTRACT.md" },
  { domain: "Behavior preview wording and inline edits", resolver: "packages/core/src/resolvers/behavior-preview.resolver.ts", test: "tests/behavior-preview.resolver.test.ts", source: "docs/MCP_CONTRACT.md" },
  { domain: "brief moves free-slot rule", resolver: "packages/core/src/resolvers/brief-move.resolver.ts", test: "tests/brief-move.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "historical completion timing", resolver: "packages/core/src/resolvers/completion-timing.resolver.ts", test: "tests/completion-timing.resolver.test.ts", source: "docs/DATETIME_STRATEGY.md" },
  { domain: "briefing planner", resolver: "packages/core/src/resolvers/briefing-plan.resolver.ts", test: "tests/briefing-plan.resolver.test.ts", source: "docs/TICKETS.md" },
  { domain: "briefing analysis lanes", resolver: "packages/core/src/resolvers/briefing-analysis.resolver.ts", test: "tests/briefing-analysis.resolver.test.ts", source: "docs/TICKETS.md" },
  { domain: "coach signals", resolver: "packages/core/src/resolvers/coach-signals.resolver.ts", test: "tests/coach-signals.resolver.test.ts", source: "docs/DATA_MODEL.md" },
  { domain: "coach signals version 2", resolver: "packages/core/src/resolvers/coach-signals-v2.resolver.ts", test: "tests/coach-signals-v2.resolver.test.ts", source: "docs/DATA_MODEL.md" },
  { domain: "advice matcher", resolver: "packages/core/src/resolvers/advice-matcher.resolver.ts", test: "tests/advice-matcher.resolver.test.ts", source: "packages/core/src/types/advice-cards.ts" },
  { domain: "advisor avatar state and gesture", resolver: "packages/core/src/resolvers/advisor-avatar.resolver.ts", test: "tests/advisor-avatar.resolver.test.ts", source: "packages/core/src/advisor-avatar/catalog.json" },
  { domain: "chat starters", resolver: "packages/core/src/resolvers/chat-starters.resolver.ts", test: "tests/chat-starters.resolver.test.ts", source: "packages/core/src/data/chat-starters.json" },
  {
    domain: "day-progress layout",
    resolver: "packages/core/src/resolvers/day-progress.resolver.ts",
    test: "tests/day-progress.resolver.test.ts",
    source: "docs/UI_SPEC.md",
  },
  {
    domain: "timeline duration and external context",
    resolver: "packages/core/src/resolvers/timeline-context.resolver.ts",
    test: "tests/timeline-context.resolver.test.ts",
    source: "docs/PRODUCT_SPEC.md",
  },
  {
    domain: "travel itinerary and occupancy",
    resolver: "packages/core/src/resolvers/travel.resolver.ts",
    test: "tests/travel.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "chat 7-day travel horizon and etag-free event revision matching",
    resolver: "packages/core/src/resolvers/travel-horizon.resolver.ts",
    compatibility: "lib/resolvers/travel-horizon.resolver.ts",
    test: "tests/travel-horizon.resolver.test.ts",
    source: "docs/LEGAL.md",
  },
  {
    domain: "first-party longitudinal behavioral patterns",
    resolver: "packages/core/src/resolvers/longitudinal-patterns.resolver.ts",
    compatibility: "lib/resolvers/longitudinal-patterns.resolver.ts",
    test: "tests/longitudinal-patterns.resolver.test.ts",
    source: "docs/plans/2026-11-25-google-workspace-mcp-migration.md",
  },
  {
    domain: "departure model",
    resolver: "packages/core/src/resolvers/departure.resolver.ts",
    test: "tests/departure.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "weather travel margin",
    resolver: "packages/core/src/resolvers/weather-margin.resolver.ts",
    test: "tests/weather-margin.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "completion place labels and Where suggestions",
    resolver: "packages/core/src/resolvers/place-label.resolver.ts",
    test: "tests/place-label.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "account deletion API and Sign in with Apple notifications",
    resolver: "packages/core/src/resolvers/account-deletion.resolver.ts",
    test: "tests/account-deletion.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "day notes",
    resolver: "packages/core/src/resolvers/day-note.resolver.ts",
    test: "tests/day-note.resolver.test.ts",
    source: "docs/TICKETS.md",
  },
  {
    domain: "Periods",
    resolver: "packages/core/src/resolvers/period.resolver.ts",
    compatibility: "lib/resolvers/period.resolver.ts",
    test: "tests/period.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "BehaviorLog day-note restore and import",
    resolver: "packages/core/src/resolvers/behaviorlog-day-note.resolver.ts",
    test: "tests/behaviorlog-day-note.resolver.test.ts",
    source: "docs/EXPORT_FORMATS.md",
  },
  {
    domain: "BehaviorLog Period import and restore",
    resolver: "packages/core/src/resolvers/behaviorlog-period.resolver.ts",
    test: "tests/behaviorlog-period.resolver.test.ts",
    source: "docs/EXPORT_FORMATS.md",
  },
  {
    domain: "connector completion matching",
    resolver: "packages/core/src/resolvers/activity-match.resolver.ts",
    test: "tests/activity-match.resolver.test.ts",
    source: "docs/plans/2026-11-10-connector-completion-architecture.md",
  },
  {
    domain: "connector completion check schedule",
    resolver: "packages/core/src/resolvers/completion-check-schedule.resolver.ts",
    test: "tests/completion-check-schedule.resolver.test.ts",
    source: "docs/NOTIFICATION_SPEC.md",
  },
  {
    domain: "Note shortcuts",
    resolver: "packages/core/src/resolvers/note-suggestion.resolver.ts",
    test: "tests/note-suggestion.resolver.test.ts",
    source: "docs/PRODUCT_SPEC.md",
  },
  {
    domain: "recurrence",
    resolver: "packages/core/src/resolvers/recurrence.resolver.ts",
    compatibility: "lib/resolvers/recurrence.resolver.ts",
    test: "tests/recurrence.resolver.test.ts",
    source: "docs/RECURRENCE_RULES.md",
  },
  {
    domain: "occurrence",
    resolver: "packages/core/src/resolvers/occurrence.resolver.ts",
    compatibility: "lib/resolvers/occurrence.resolver.ts",
    test: "tests/occurrence.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "behavior definition history",
    resolver: "packages/core/src/resolvers/behavior-definition.resolver.ts",
    compatibility: "lib/resolvers/behavior-definition.resolver.ts",
    test: "tests/behavior-definition.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "Behaviors of Opportunity",
    resolver: "packages/core/src/resolvers/opportunity.resolver.ts",
    compatibility: "lib/resolvers/opportunity.resolver.ts",
    test: "tests/opportunity.resolver.test.ts",
    source: "docs/RECURRENCE_RULES.md",
  },
  {
    domain: "alongside effective value",
    resolver: "packages/core/src/resolvers/alongside.resolver.ts",
    compatibility: "lib/resolvers/alongside.resolver.ts",
    test: "tests/alongside.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "effective Where",
    resolver: "packages/core/src/resolvers/effective-where.resolver.ts",
    compatibility: "lib/resolvers/effective-where.resolver.ts",
    test: "tests/effective-where.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "alongside pairing",
    resolver: "packages/core/src/resolvers/alongside-pairing.resolver.ts",
    compatibility: "lib/resolvers/alongside-pairing.resolver.ts",
    test: "tests/alongside-pairing.resolver.test.ts",
    source: "docs/DATETIME_STRATEGY.md",
  },
  {
    domain: "schedule evidence",
    resolver: "packages/core/src/resolvers/schedule-evidence.resolver.ts",
    test: "tests/schedule-evidence.resolver.test.ts",
    source: "docs/DATETIME_STRATEGY.md",
  },
  {
    domain: "alongside schedule pairing",
    resolver: "packages/core/src/resolvers/alongside-schedule-pairing.resolver.ts",
    compatibility: "lib/resolvers/alongside-schedule-pairing.resolver.ts",
    test: "tests/alongside-schedule-pairing.resolver.test.ts",
    source: "docs/DATETIME_STRATEGY.md",
  },
  {
    domain: "Daily Brief opportunity lines",
    resolver: "packages/core/src/resolvers/brief-opportunity.resolver.ts",
    compatibility: "lib/resolvers/brief-opportunity.resolver.ts",
    test: "tests/brief-opportunity.resolver.test.ts",
    source: "docs/DATETIME_STRATEGY.md",
  },
  {
    domain: "timeline",
    resolver: "packages/core/src/resolvers/timeline.resolver.ts",
    compatibility: "lib/resolvers/timeline.resolver.ts",
    test: "tests/timeline.resolver.test.ts",
    source: "docs/UI_SPEC.md",
  },
  {
    domain: "behavior configuration history",
    resolver: "packages/core/src/resolvers/behavior-configuration.resolver.ts",
    compatibility: "lib/resolvers/behavior-configuration.resolver.ts",
    test: "tests/behavior-configuration.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "sub-behaviors",
    resolver: "packages/core/src/resolvers/sub-behavior.resolver.ts",
    compatibility: "lib/resolvers/sub-behavior.resolver.ts",
    test: "tests/sub-behavior.resolver.test.ts",
    source: "docs/RECURRENCE_RULES.md",
  },
  {
    domain: "optimistic timeline status",
    resolver: "packages/core/src/resolvers/timeline-optimistic-status.resolver.ts",
    compatibility: "lib/resolvers/timeline-optimistic-status.resolver.ts",
    test: "tests/timeline-optimistic-status.test.ts",
    source: "docs/UI_SPEC.md",
  },
  {
    domain: "occurrence time tracking",
    resolver: "packages/core/src/resolvers/time-tracking.resolver.ts",
    compatibility: "lib/resolvers/time-tracking.resolver.ts",
    test: "tests/time-tracking.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "status",
    resolver: "packages/core/src/resolvers/status.resolver.ts",
    compatibility: "lib/resolvers/status.resolver.ts",
    test: "tests/status.resolver.test.ts",
    source: "docs/USER_FLOWS.md",
  },
  {
    domain: "reminder",
    resolver: "packages/core/src/resolvers/reminder.resolver.ts",
    compatibility: "lib/resolvers/reminder.resolver.ts",
    test: "tests/reminder.resolver.test.ts",
    source: "docs/NOTIFICATION_SPEC.md",
  },
  {
    domain: "native reminder coverage",
    resolver: "packages/core/src/resolvers/native-reminder.resolver.ts",
    compatibility: "lib/resolvers/native-reminder.resolver.ts",
    test: "tests/native-reminder.resolver.test.ts",
    source: "docs/DESKTOP_BUILD.md",
  },
  {
    domain: "archive notes",
    resolver: "packages/core/src/resolvers/archive-note.resolver.ts",
    test: "tests/archive-note.resolver.test.ts",
    source: "docs/DATA_MODEL.md",
  },
  {
    domain: "desktop account synchronization",
    resolver: "packages/core/src/resolvers/account-sync.resolver.ts",
    test: "tests/account-sync.resolver.test.ts",
    source: "docs/DESKTOP_BUILD.md",
  },
  {
    domain: "account synchronization working set",
    resolver: "packages/core/src/resolvers/account-sync-working-set.resolver.ts",
    test: "tests/account-sync-working-set.resolver.test.ts",
    source: "docs/plans/2026-12-10-incremental-delta-sync.md",
  },
  {
    domain: "analytics",
    resolver: "packages/core/src/resolvers/analytics.resolver.ts",
    compatibility: "lib/resolvers/analytics.resolver.ts",
    test: "tests/analytics.resolver.test.ts",
    source: "docs/UI_SPEC.md",
  },
  {
    domain: "export",
    resolver: "packages/core/src/resolvers/export.resolver.ts",
    compatibility: "lib/resolvers/export.resolver.ts",
    test: "tests/export.resolver.test.ts",
    source: "docs/EXPORT_FORMATS.md",
  },
  {
    domain: "behaviorlog import",
    resolver: "packages/core/src/resolvers/behaviorlog-import.resolver.ts",
    compatibility: "lib/resolvers/behaviorlog-import.resolver.ts",
    test: "tests/behaviorlog-import.resolver.test.ts",
    source: "docs/EXPORT_FORMATS.md",
  },
  {
    domain: "behaviorlog restore preview",
    resolver: "packages/core/src/resolvers/behaviorlog-restore.resolver.ts",
    compatibility: "lib/resolvers/behaviorlog-restore.resolver.ts",
    test: "tests/behaviorlog-restore.resolver.test.ts",
    source: "docs/EXPORT_FORMATS.md",
  },
  {
    domain: "imported intervention promotion",
    resolver: "packages/core/src/resolvers/imported-intervention-promotion.resolver.ts",
    compatibility: "lib/resolvers/imported-intervention-promotion.resolver.ts",
    test: "tests/imported-intervention-promotion.test.ts",
    source: "docs/NOTIFICATION_SPEC.md",
  },
  {
    domain: "public trust evidence",
    resolver: "lib/resolvers/public-trust-evidence.resolver.ts",
    test: "tests/public-trust-evidence.resolver.test.ts",
    source: "schemas/public-trust-evidence.schema.json",
  },
];

// The registry above is the source of truth. No document repeats it.
for (const entry of resolverRegistry) {
  assert(exists(entry.source), `${entry.resolver} names a source that does not exist: ${entry.source}.`);
  if (entry.compatibility) {
    const moduleName = path.basename(entry.resolver, ".ts");
    assert(
      read(entry.compatibility).trim() === `export * from "@cadence/core/resolvers/${moduleName}";`,
      `${entry.compatibility} must remain a compatibility export for ${entry.resolver}.`,
    );
  }

  if (exists(entry.resolver)) {
    assert(exists(entry.test), `${entry.resolver} exists but paired test is missing: ${entry.test}`);
    const content = read(entry.resolver);
    const forbiddenPatterns = [
      [/@supabase\/supabase-js/, "direct Supabase client import"],
      [/from ["']react["']|from ["']next\//, "React or Next import"],
      [/\b(window|document|navigator|localStorage|Notification)\b/, "browser global"],
      [/\bfetch\s*\(/, "network fetch"],
      [/\b(sequenzy|web-push|nodemailer)\b/i, "email/push provider"],
      [/process\.env/, "environment access"],
    ];
    for (const [pattern, label] of forbiddenPatterns) {
      assert(!pattern.test(content), `${entry.resolver} must not use ${label}; move orchestration to services/repositories.`);
    }
  } else {
    failures.push(`Missing required resolver implementation: ${entry.resolver}.`);
  }
}

for (const file of walk("packages/core/src/resolvers")) {
  assert(resolverRegistry.some((entry) => entry.resolver === file), `${file} needs a registry entry and paired test.`);
}

const occurrenceResolver = read("packages/core/src/resolvers/occurrence.resolver.ts");
const occurrenceService = read("lib/services/occurrence.service.ts");
assert(
  occurrenceResolver.includes("export function normalizeOccurrenceScheduleGraph"),
  "Occurrence resolver must own typed schedule-graph normalization.",
);
assert(
  occurrenceResolver.includes("export function planOccurrenceRepair"),
  "Occurrence resolver must own explicit missing-occurrence repair planning.",
);
assert(
  occurrenceService.includes('normalization.status !== "valid"'),
  "Occurrence service must reject non-valid active schedule graphs.",
);
assert(
  !occurrenceService.includes(
    ".filter((schedule) => schedule.timeEntries.length > 0)",
  ),
  "Occurrence service must not filter empty schedules into a successful no-op.",
);

for (const file of walk("app")) {
  if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
  assert(!file.includes("dashboard"), `Forbidden dashboard route/file exists: ${file}`);
}
assert(!read("lib/navigation.ts").includes("/dashboard"), "Navigation must not include /dashboard.");

const uiAndRouteFiles = [...walk("app"), ...walk("components")].filter(
  (file) => file.endsWith(".ts") || file.endsWith(".tsx"),
);
const directSupabaseWritePattern = /\.(?:rpc|upsert)\s*\(/;

for (const file of uiAndRouteFiles) {
  assert(
    !directSupabaseWritePattern.test(read(file)),
    `${file} calls Supabase .rpc() or .upsert() directly; UI and route callers must use a service/repository boundary.`,
  );
}

for (const fixture of [
  "tests/fixtures/governance/resolver-direct-rpc.txt",
  "tests/fixtures/governance/resolver-direct-upsert.txt",
]) {
  assert(
    directSupabaseWritePattern.test(read(fixture)),
    `${fixture} must remain a negative fixture for direct Supabase caller bypasses.`,
  );
}
const suspiciousBusinessTerms = [
  "intervalDays",
  "dayOfMonth",
  "reminder_offset_minutes",
  "scheduled_send_at",
  "status === \"unresolved\"",
];
for (const file of uiAndRouteFiles) {
  const content = read(file);
  for (const term of suspiciousBusinessTerms) {
    if (content.includes(term)) {
      failures.push(`${file} contains business-logic term '${term}'. If intentional, move calculation to a resolver/service and keep UI/API thin.`);
    }
  }
}

if (exists("app/api")) {
  for (const file of walk("app/api")) {
    if (!file.endsWith("route.ts") && !file.endsWith("route.tsx")) continue;
    const content = read(file);
    const doesNontrivialWork = /insert\(|update\(|delete\(|select\(|\.rpc\s*\(|\.upsert\s*\(|transactional\.send|webpush|for \(|while \(/.test(content);
    if (doesNontrivialWork) {
      assert(/from ["']@?\/?lib\/services|from ["']@\/lib\/services/.test(content), `${file} appears to perform orchestration; API routes must call services.`);
    }
  }
}

// Ambiguous PostgREST embeds (PGRST201) need no database to find: the generated types list
// every foreign key. The script also asserts its negative fixture still fails.
const embedCheck = spawnSync(process.execPath, [filePath("scripts/check-postgrest-embeds.mjs")], {
  cwd: root, encoding: "utf8",
});
assert(embedCheck.status === 0, `PostgREST embed validation failed:\n${(
  embedCheck.stderr || embedCheck.stdout || "Unknown error"
).trim()}`);
if (embedCheck.status === 0 && embedCheck.stdout.trim()) notes.push(embedCheck.stdout.trim());

if (failures.length > 0) {
  console.error(`resolvers:check failed with ${failures.length} issue(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  if (notes.length > 0) {
    console.error("Notes:");
    for (const note of notes) console.error(`- ${note}`);
  }
  process.exit(1);
}

console.log("resolvers:check passed (resolver modules and caller boundaries checked).");
for (const note of notes) console.log(`note: ${note}`);
