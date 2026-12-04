import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every table in schema `public` has Row Level Security enabled and a
 * `user_id` column, read statically from supabase/migrations in file order.
 *
 * tests/rls-policy-registry.test.ts asserts policies and grants for a fixed
 * list of early tables. This test asserts less about each table and covers
 * every table, including ones added later.
 *
 * Not covered: what the policies say (a table can enable RLS and still have a
 * wrong policy; `npm run supabase:rls-smoke` and tests/sql cover behaviour),
 * tables in the private schemas (no API role can reach them), and tables
 * created by dynamic SQL inside a function body.
 */

const MIGRATION_DIRECTORY = path.resolve(__dirname, "..", "supabase", "migrations");

/** Tables that are owned by a user through a column other than `user_id`. */
const OWNER_COLUMN_EXCEPTIONS: Record<string, string> = {
  profiles: "Uses `id`, which is auth.users.id. Its ownership rule is `id = auth.uid()` (AGENTS.md, Supabase CLI rules).",
};

/** Tables that hold no user's data. They still need RLS, so no API role reads them directly. */
const NOT_USER_OWNED: Record<string, string> = {
  travel_route_global_quota: "One row per UTC date: the app-wide count of route requests. Read and written only by database functions.",
  travel_spend_global_day: "One row per UTC date: the app-wide reserved travel spend. Read and written only by database functions.",
};

type TableState = { createdIn: string; rls: boolean; userId: boolean };
type Migration = { file: string; sql: string };

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** `public.name`, `"public"."name"` or a bare `name`; null for a table in another schema. */
function publicTableName(reference: string): string | null {
  const parts = reference.replace(/"/g, "").toLowerCase().split(".");
  if (parts.length === 1) return parts[0];
  return parts.length === 2 && parts[0] === "public" ? parts[1] : null;
}

const NAME = String.raw`((?:"?\w+"?\.)?"?\w+"?)`;
const CREATE_TABLE = new RegExp(String.raw`\bcreate (?:unlogged )?table (?:if not exists )?${NAME} ?\((.*?)\) ?;`, "gi");
const DROP_TABLE = new RegExp(String.raw`\bdrop table (?:if exists )?${NAME}`, "gi");
const ALTER_TABLE = new RegExp(String.raw`\balter table (?:if exists )?(?:only )?${NAME} ([^;]*);`, "gi");
const USER_ID_COLUMN = /(?:^|[,(]) ?"?user_id"? /i;

/** Replays the migrations and returns the public tables that exist at the end. */
function publicTables(migrations: Migration[]): Map<string, TableState> {
  const tables = new Map<string, TableState>();
  for (const { file, sql } of migrations) {
    const text = stripComments(sql).replace(/\s+/g, " ");
    type Step = { index: number; apply: () => void };
    const steps: Step[] = [];

    for (const match of text.matchAll(CREATE_TABLE)) {
      const name = publicTableName(match[1]);
      if (!name) continue;
      steps.push({
        index: match.index,
        apply: () => {
          if (!tables.has(name)) tables.set(name, { createdIn: file, rls: false, userId: USER_ID_COLUMN.test(match[2]) });
        },
      });
    }
    for (const match of text.matchAll(DROP_TABLE)) {
      const name = publicTableName(match[1]);
      if (name) steps.push({ index: match.index, apply: () => void tables.delete(name) });
    }
    for (const match of text.matchAll(ALTER_TABLE)) {
      const name = publicTableName(match[1]);
      if (!name) continue;
      const action = match[2];
      steps.push({
        index: match.index,
        apply: () => {
          const table = tables.get(name);
          if (!table) return;
          if (/\benable row level security\b/i.test(action)) table.rls = true;
          if (/\bdisable row level security\b/i.test(action)) table.rls = false;
          if (/\badd (?:column )?(?:if not exists )?"?user_id"? /i.test(action)) table.userId = true;
          if (/\bdrop (?:column )?(?:if exists )?"?user_id"?(?: |$)/i.test(action)) table.userId = false;
          if (/\brename (?:column )?"?user_id"? to /i.test(action)) table.userId = false;
          const renamed = action.match(/^rename to "?(\w+)"?/i);
          if (renamed) {
            tables.delete(name);
            tables.set(renamed[1].toLowerCase(), table);
          }
        },
      });
    }

    for (const step of steps.sort((a, b) => a.index - b.index)) step.apply();
  }
  return tables;
}

function findProblems(
  tables: Map<string, TableState>,
  ownerExceptions: Record<string, string>,
  notUserOwned: Record<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [name, table] of tables) {
    if (!table.rls) {
      problems.push(
        `public.${name} (${table.createdIn}) has no Row Level Security. Add \`alter table public.${name} enable row level security;\` and its policies in a new migration.`,
      );
    }
    if (!table.userId && !(name in ownerExceptions) && !(name in notUserOwned)) {
      problems.push(
        `public.${name} (${table.createdIn}) has no user_id column. Add \`user_id uuid not null references auth.users(id) on delete cascade\` and policies with \`user_id = (select auth.uid())\`.`,
      );
    }
  }
  for (const name of [...Object.keys(ownerExceptions), ...Object.keys(notUserOwned)]) {
    const table = tables.get(name);
    if (!table) problems.push(`The exceptions list names public.${name}, which no migration creates. Remove the entry.`);
    else if (table.userId) problems.push(`public.${name} has a user_id column, so it needs no exception. Remove the entry.`);
  }
  return problems;
}

function formatProblems(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "Public tables must have Row Level Security and a user_id column:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "Every table in schema public is reachable through the API with the browser's key, so RLS is",
    "the only thing that keeps one account's rows from another. Put the fix in a new migration;",
    "never edit an existing one. Then update docs/DATA_MODEL.md and regenerate the database types.",
    "A table that should not be reachable from the API at all belongs in a private schema.",
    "If a public table really holds no user's data, it still needs RLS; add it with a reason to",
    "NOT_USER_OWNED in tests/governance-rls-ownership.test.ts, in the same change.",
  ].join("\n");
}

function readMigrations(): Migration[] {
  return fs
    .readdirSync(MIGRATION_DIRECTORY)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => ({ file, sql: fs.readFileSync(path.join(MIGRATION_DIRECTORY, file), "utf8") }));
}

describe("RLS and ownership of public tables", () => {
  const tables = publicTables(readMigrations());

  it("finds the public tables, so the scan is not vacuous", () => {
    expect(tables.size).toBeGreaterThanOrEqual(60);
    for (const name of ["profiles", "behaviors", "occurrences", "periods", "chat_messages", "travel_leave_reminders"]) {
      expect(tables.has(name), name).toBe(true);
    }
    expect([...tables.keys()].some((name) => name.includes("."))).toBe(false);
  });

  it("requires RLS and a user_id column on every public table", () => {
    expect(formatProblems(findProblems(tables, OWNER_COLUMN_EXCEPTIONS, NOT_USER_OWNED))).toBe("");
  });

  it("fails a new table without RLS or without user_id", () => {
    const base: Migration = {
      file: "1_base.sql",
      sql: `
        create table public.good (id uuid primary key, user_id uuid not null references auth.users(id));
        alter table public.good enable row level security;
        create table cadence_private.sealed (id uuid primary key); -- private schema, out of scope
      `,
    };
    expect(findProblems(publicTables([base]), {}, {})).toEqual([]);

    const noRls = publicTables([base, { file: "2_no_rls.sql", sql: "create table public.streaks (\n  id uuid primary key,\n  user_id uuid not null\n);" }]);
    const noRlsProblems = findProblems(noRls, {}, {});
    expect(noRlsProblems).toHaveLength(1);
    expect(noRlsProblems[0]).toContain("public.streaks (2_no_rls.sql) has no Row Level Security");
    expect(noRlsProblems[0]).toContain("alter table public.streaks enable row level security;");

    const noOwner = publicTables([
      base,
      { file: "3_no_owner.sql", sql: "create table if not exists shared_notes (id uuid primary key, last_user_id_seen uuid);\nalter table shared_notes enable row level security;" },
    ]);
    const noOwnerProblems = findProblems(noOwner, {}, {});
    expect(noOwnerProblems).toHaveLength(1);
    expect(noOwnerProblems[0]).toContain("public.shared_notes (3_no_owner.sql) has no user_id column");
    expect(formatProblems(noOwnerProblems)).toContain("new migration");
    expect(findProblems(noOwner, {}, { shared_notes: "test" })).toEqual([]);
  });

  it("follows later migrations: add column, drop table, disable RLS and rename", () => {
    const create: Migration = { file: "1.sql", sql: "create table public.t (id uuid primary key);" };
    const fixed = publicTables([
      create,
      { file: "2.sql", sql: "alter table public.t add column user_id uuid not null;\nalter table only public.t enable row level security;" },
    ]);
    expect(findProblems(fixed, {}, {})).toEqual([]);

    expect(publicTables([create, { file: "2.sql", sql: "drop table if exists public.t;" }]).size).toBe(0);

    const disabled = publicTables([...[create], { file: "2.sql", sql: "alter table public.t add column user_id uuid; alter table public.t enable row level security;" }, { file: "3.sql", sql: "alter table public.t disable row level security;" }]);
    expect(findProblems(disabled, {}, {})[0]).toContain("has no Row Level Security");

    const renamed = publicTables([create, { file: "2.sql", sql: "alter table public.t rename to u;" }]);
    expect([...renamed.keys()]).toEqual(["u"]);
    expect(findProblems(renamed, {}, {})).toHaveLength(2);

    // A commented-out statement does not count.
    const commented = publicTables([create, { file: "2.sql", sql: "-- alter table public.t enable row level security;" }]);
    expect(commented.get("t")?.rls).toBe(false);
  });

  it("fails a stale exception", () => {
    const tablesWithOwner = publicTables([
      { file: "1.sql", sql: "create table public.a (user_id uuid); alter table public.a enable row level security;" },
    ]);
    expect(findProblems(tablesWithOwner, {}, { a: "stale" })[0]).toContain("needs no exception");
    expect(findProblems(tablesWithOwner, { gone: "stale" }, {})[0]).toContain("which no migration creates");
  });
});
