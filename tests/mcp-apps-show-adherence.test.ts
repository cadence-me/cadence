// Ticket 436: the `show_adherence` transport tool. The adherence read runs for real over
// mocked repositories in tests/integration-read.test.ts; here it is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADHERENCE_DEFINITION, INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, validateAgainstSchema } from "@cadence/core/integration";
import { recordIntegrationActivity } from "@/lib/db/integration.repo";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { SHOW_ADHERENCE_OUTPUT_SCHEMA, showAdherenceTool, type ShowAdherenceOutput } from "@/lib/mcp/apps/show-adherence";
import { readIntegrationAdherence } from "@/lib/services/integration-read.service";
import { consumeMcpRateLimit } from "@/lib/services/oauth/server";
import { FIXTURE_ADHERENCE } from "@/packages/mcp-views/src/fixtures";

vi.mock("@/lib/services/oauth/server", () => ({ consumeMcpRateLimit: vi.fn() }));
vi.mock("@/lib/db/integration.repo", () => ({ recordIntegrationActivity: vi.fn() }));
vi.mock("@/lib/services/integration-read.service", async (original) => ({ ...await original<object>(), readIntegrationAdherence: vi.fn() }));

const context = (scopes = ["cadence.read"]) => ({ userId: "user-a", supabase: {}, now: new Date("2026-11-25T15:00:00Z"),
  tokenExpiresAt: new Date(), actor: { channel: "mcp", clientId: "client", clientLabel: "Test", grantId: "grant-a", grantedScopes: scopes } }) as unknown as IntegrationContext;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const counts = (completed: number, not_completed: number, unresolved = 0) => ({ completed, not_completed, unresolved, needs_decision: unresolved,
  adherence_rate: completed + not_completed ? completed / (completed + not_completed) : null, opportunity_completed_count: 0 });
let behaviors: object[];
let extra: object;
const show = showAdherenceTool.run;

beforeEach(() => {
  behaviors = [
    { behavior_id: id(1), behavior_title: "Never", state: "active", ...counts(0, 0) },
    { behavior_id: id(2), behavior_title: "Read", state: "archived", ...counts(1, 1, 2) },
    { behavior_id: id(3), behavior_title: "Gym", state: "active", ...counts(5, 0) },
  ];
  extra = {};
  vi.mocked(consumeMcpRateLimit).mockResolvedValue({ allowed: true, limit: 120, remaining: 119, resetAt: "", retryAfterSeconds: 1 });
  vi.mocked(recordIntegrationActivity).mockResolvedValue();
  vi.mocked(readIntegrationAdherence).mockImplementation(async (_context, rangeFor) => ({ today: "2026-11-25", summary: {
    ...rangeFor("2026-11-25"), timezone: "America/New_York", adherence_definition: ADHERENCE_DEFINITION, overall: counts(6, 1, 2), behaviors, period_split: null, ...extra,
  } }) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe("show_adherence", () => {
  it("reviews the last seven days by default, with the most resolved Behavior first", async () => {
    const result = await show(context(), {});
    expect(result).toMatchObject({ ok: true, value: { days: 7, today_local_date: "2026-11-25", start_local_date: "2026-11-19", end_local_date: "2026-11-25" },
      meta: { "com.cadence-me/granted_scopes": ["cadence.read"] } });
    const { behaviors: rows } = (result as { value: ShowAdherenceOutput }).value;
    expect(rows.map((row) => row.behavior_title)).toEqual(["Gym", "Read"]);
    expect(consumeMcpRateLimit).toHaveBeenCalledExactlyOnceWith("grant-a", "read");
    expect(vi.mocked(recordIntegrationActivity).mock.calls.map((call) => call[1])).toEqual([{ operation: "show_adherence", targetIds: [], outcome: "success", errorCode: null }]);
  });

  it("takes 366 days or a pair of dates, and refuses anything else", async () => {
    expect(await show(context(), { days: 366 })).toMatchObject({ ok: true, value: { days: 366, start_local_date: "2025-11-25" } });
    expect(await show(context(), { start_local_date: "2026-11-01", end_local_date: "2026-11-10" })).toMatchObject({ ok: true, value: { days: null } });
    expect(await show(context(), { start_local_date: "2026-11-10", end_local_date: "2026-11-01" }))
      .toMatchObject({ ok: false, error: { code: "invalid_input", field_errors: [{ path: "$.end_local_date", message: "must be on or after start_local_date" }] } });
    for (const input of [{ days: 367 }, { days: 0 }, { days: 7, start_local_date: "2026-11-01", end_local_date: "2026-11-02" }, { start_local_date: "2025-01-01", end_local_date: "2026-11-02" },
      { start_local_date: "2026-02-30", end_local_date: "2026-11-02" }, { behavior_ids: [] }]) {
      expect(await show(context(), input), JSON.stringify(input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
  });

  it("is a read tool linked to its view", async () => {
    expect(showAdherenceTool.descriptor()).toMatchObject({ name: "show_adherence", annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      securitySchemes: [{ type: "oauth2", scopes: ["cadence.read"] }], _meta: { ui: { resourceUri: "ui://cadence/adherence/v1.html" } } });
    expect(await show(context(["cadence.occurrences.write"]), {})).toMatchObject({ ok: false, error: { code: "insufficient_scope" } });
  });

  it("refuses a result with a field outside the projection", async () => {
    extra = { calendar_events: [{ title: "private" }] };
    const failed = await show(context(), {});
    expect(failed).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(JSON.stringify(failed)).not.toContain("private");
  });

  it("closes every output object and names no excluded data class and no streak", () => {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== "object") return;
      const { properties, additionalProperties } = node as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      if (properties) {
        expect(additionalProperties, Object.keys(properties).join()).toBe(false);
        for (const key of Object.keys(properties)) {
          for (const fragment of [...INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, "location", "leave", "tracked", "note", "streak"]) {
            if (key !== "not_completed") expect(key.includes(fragment), `${key} contains ${fragment}`).toBe(false);
          }
        }
      }
      Object.values(node).forEach(walk);
    };
    walk(SHOW_ADHERENCE_OUTPUT_SCHEMA);
  });

  it("accepts every fixture the view tests use", () => {
    for (const [name, build] of Object.entries(FIXTURE_ADHERENCE)) {
      for (const review of Object.values(build())) {
        const checked = validateAgainstSchema(SHOW_ADHERENCE_OUTPUT_SCHEMA, review);
        expect(checked.ok ? [] : checked.issues, name).toEqual([]);
      }
    }
  });
});
