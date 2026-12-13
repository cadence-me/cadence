import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  declaresProjection,
  findProjectionViolations,
  projectionTouches,
  stripComments,
  SYNCED_TABLES,
} from "../scripts/check-account-sync-projection-migrations.mjs";

/**
 * scripts/check-account-sync-projection-migrations.mjs (Ticket 410, §2.1): a migration from
 * the change index on that may change projected output resynchronizes devices or says why not.
 */

const late = "supabase/migrations/20261220120000_example.sql";
const early = "supabase/migrations/20261201120000_example.sql";

describe("account sync projection migrations check", () => {
  it("flags a late migration that redefines a projection function without a declaration", () => {
    const sql = "create or replace function cadence_private.account_sync_project_rows(p_kind text, p_ids text[]) returns jsonb as $$ select '[]' $$;";
    expect(projectionTouches(sql)).toEqual(["account_sync_project_rows"]);
    expect(findProjectionViolations([{ file: late, sql }])).toEqual([{ file: late, touches: ["account_sync_project_rows"] }]);
  });

  it("ignores migrations before the change index", () => {
    const sql = "insert into cadence_private.account_sync_contract_row_rules values (16, 'x', 'y');";
    expect(findProjectionViolations([{ file: early, sql }])).toEqual([]);
  });

  it("accepts force_resync_all, a contract bump or an unchanged reason", () => {
    const touch = "update cadence_private.account_sync_contract_additions set contract = 16;";
    expect(declaresProjection(`${touch}\nselect cadence_private.account_sync_force_resync_all();`)).toBe(true);
    expect(declaresProjection(`-- account-sync-projection: new contract 16 (adds a kind)\n${touch}`)).toBe(true);
    expect(declaresProjection(`-- account-sync-projection: unchanged (the rewrite is byte-identical)\n${touch}`)).toBe(true);
    expect(declaresProjection(`-- account-sync-projection: unchanged\n${touch}`)).toBe(false);
    expect(declaresProjection(`-- select cadence_private.account_sync_force_resync_all();\n${touch}`)).toBe(false);
  });

  it("flags column DDL on a synced table but not constraints, policies or other tables", () => {
    expect(projectionTouches("alter table public.day_notes add column mood text;")).toEqual(["alter table day_notes"]);
    expect(projectionTouches("alter table public.occurrences alter column note set default '';")).toEqual(["alter table occurrences"]);
    expect(projectionTouches("alter table public.behaviors drop column legacy;")).toEqual(["alter table behaviors"]);
    expect(projectionTouches("alter table public.day_notes add constraint day_notes_note_length check (length(note) < 10);")).toEqual([]);
    expect(projectionTouches("alter table public.day_notes enable row level security;")).toEqual([]);
    expect(projectionTouches("alter table public.chat_messages add column extra text;")).toEqual([]);
  });

  it("does not match longer names or names in comments", () => {
    expect(projectionTouches("select public.read_account_sync_snapshot(15);")).toEqual([]);
    expect(projectionTouches("-- calls cadence_private.account_sync_snapshot()\nselect 1;")).toEqual([]);
    expect(stripComments("select 1; /* account_sync_snapshot */ -- normalize_account_sync_row\n")).not.toMatch(/account_sync/);
  });

  it("covers the 26 tables the change index watches", () => {
    expect(new Set(SYNCED_TABLES).size).toBe(26);
  });

  it("passes on the repository's migrations", () => {
    const migrations = readdirSync("supabase/migrations").filter((file) => file.endsWith(".sql"))
      .map((file) => ({ file, sql: readFileSync(`supabase/migrations/${file}`, "utf8") }));
    expect(findProjectionViolations(migrations)).toEqual([]);
  });
});
