#!/usr/bin/env node
// Fails a hosted migration that may change what an existing account sync contract projects
// without telling devices (Ticket 410, docs/plans/2026-12-10-incremental-delta-sync.md §2.1).
//
//   node scripts/check-account-sync-projection-migrations.mjs
//
// Devices hold a cursor into the change index. A migration that changes projected output
// without writing the rows (a new snapshot function, a registry row, DDL that rewrites or
// defaults a synced column) leaves their baselines stale with no change row to tell them.
// From the change index migration on, a migration that touches a projection name or alters
// a synced table must do one of:
//   - call cadence_private.account_sync_force_resync_all() (every device does one full round);
//   - carry `-- account-sync-projection: new contract <n> (<reason>)` (a contract bump);
//   - carry `-- account-sync-projection: unchanged (<reason>)`.
//
// The decision is in exported pure functions; tests use in-memory input
// (tests/account-sync-projection-migrations.test.ts).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The first migration with the change index: older migrations predate device cursors. */
export const CHANGE_INDEX_VERSION = "20261213120000";

/** Functions and registry tables whose change can alter projected output. */
export const PROJECTION_NAMES = [
  "account_sync_snapshot",
  "normalize_account_sync_row",
  "project_account_sync_snapshot",
  "account_sync_project_rows",
  "account_sync_current_contract",
  "account_sync_contract_additions",
  "account_sync_contract_rows",
  "account_sync_contract_row_rules",
];

/** The 26 tables the change index watches (the 24 kind tables, profiles, travel_settings). */
export const SYNCED_TABLES = [
  "categories", "behaviors", "behavior_schedules", "behavior_schedule_slots", "behavior_definition_events",
  "behavior_configuration_events", "occurrences", "occurrence_status_events", "occurrence_time_sessions",
  "behaviorlog_import_runs", "behaviorlog_import_record_mappings", "imported_notes", "imported_interventions",
  "reminder_deliveries", "note_shortcut_states", "place_label_settings", "place_markers", "completion_place_labels",
  "where_suggestion_dismissals", "day_notes", "behavior_source_links", "occurrence_source_matches", "occurrence_moves",
  "periods", "profiles", "travel_settings",
];

const MARKER = /^--\s*account-sync-projection:\s*(?:unchanged|new contract \d+)\s*\(\S[^)]*\)/m;

/** The SQL without comments, so a name in a comment neither triggers nor satisfies the check. */
export function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** What in the migration may change projected output; empty when nothing does. */
export function projectionTouches(sql) {
  const code = stripComments(sql);
  const touches = PROJECTION_NAMES.filter((name) => new RegExp(`\\b${name}\\b`, "i").test(code));
  for (const table of SYNCED_TABLES) {
    const alter = new RegExp(`\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?"?${table}"?\\s+([^;]*)`, "gi");
    for (const match of code.matchAll(alter)) {
      if (/\b(add|drop|alter|rename)\s+(column\b|(?!constraint\b|policy\b)\w)/i.test(match[1])) {
        touches.push(`alter table ${table}`);
        break;
      }
    }
  }
  return touches;
}

/** True when the migration resynchronizes every device or declares its projection effect. */
export function declaresProjection(sql) {
  return MARKER.test(sql) || /\baccount_sync_force_resync_all\s*\(\s*\)/i.test(stripComments(sql));
}

/** [{ file, touches }] for checked migrations that touch projection without declaring it. */
export function findProjectionViolations(migrations) {
  return migrations
    .filter(({ file }) => path.basename(file).slice(0, 14) >= CHANGE_INDEX_VERSION)
    .map(({ file, sql }) => ({ file, touches: projectionTouches(sql), declared: declaresProjection(sql) }))
    .filter(({ touches, declared }) => touches.length > 0 && !declared)
    .map(({ file, touches }) => ({ file, touches }));
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const directory = path.join(root, "supabase/migrations");
  const migrations = readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => ({ file: `supabase/migrations/${file}`, sql: readFileSync(path.join(directory, file), "utf8") }));
  const violations = findProjectionViolations(migrations);
  if (violations.length > 0) {
    for (const { file, touches } of violations) {
      console.error(`${file} touches ${touches.join(", ")}.`);
    }
    console.error("A migration that may change projected account sync output must end with "
      + "`select cadence_private.account_sync_force_resync_all();`, bump the contract and say "
      + "`-- account-sync-projection: new contract <n> (<reason>)`, or say "
      + "`-- account-sync-projection: unchanged (<reason>)` (docs/SUPABASE_WORKFLOW.md).");
    process.exit(1);
  }
  console.log("account-sync projection migrations check passed.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
