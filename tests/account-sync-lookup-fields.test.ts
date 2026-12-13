import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT_SYNC_LOOKUP_FIELDS } from "@cadence/core/resolvers/account-sync-working-set.resolver";

// Ticket 410: the store refuses any `match` lookup outside its own list (delta::LOOKUP_FIELDS),
// which the crate compares with tests/fixtures/account-sync-lookup-fields.json. This keeps
// that copy equal to the core list the working-set planner asks from.
describe("account sync lookup fields", () => {
  it("the committed copy the store compares with equals the core list", () => {
    const copy = JSON.parse(readFileSync("tests/fixtures/account-sync-lookup-fields.json", "utf8")) as {
      fields: { kind: string; fields: string[]; rule: string }[];
    };
    // The (kind, fields) pairs decide what the store answers; the rule names are labels.
    const rows = (list: readonly { kind: string; fields: readonly string[] }[]) =>
      list.map((row) => `${row.kind} ${row.fields.join(",")}`).sort();
    expect(rows(copy.fields)).toEqual(rows(ACCOUNT_SYNC_LOOKUP_FIELDS));
  });
});
