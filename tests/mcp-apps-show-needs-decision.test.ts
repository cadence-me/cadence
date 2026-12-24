// Ticket 434: the `show_needs_decision` transport tool. The Timeline read runs for real over
// mocked repositories in tests/integration-read.test.ts; here it is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, validateAgainstSchema } from "@cadence/core/integration";
import { recordIntegrationActivity } from "@/lib/db/integration.repo";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { fitPage, SHOW_NEEDS_DECISION_OUTPUT_SCHEMA, showNeedsDecisionTool } from "@/lib/mcp/apps/show-needs-decision";
import { getIntegrationNeedsDecision } from "@/lib/services/integration-needs-decision.service";
import { IntegrationReadError, readIntegrationNeedsDecisionTimeline } from "@/lib/services/integration-read.service";
import { consumeMcpRateLimit } from "@/lib/services/oauth/server";
import { readTimelineSourceEvidence } from "@/lib/services/timeline-source-evidence.service";
import { FIXTURE_NEEDS_DECISION } from "@/packages/mcp-views/src/fixtures";
import { createNeedsDecisionServer } from "@/packages/mcp-views/src/mock-servers";

vi.mock("@/lib/services/oauth/server", () => ({ consumeMcpRateLimit: vi.fn() }));
vi.mock("@/lib/db/integration.repo", () => ({ recordIntegrationActivity: vi.fn() }));
vi.mock("@/lib/services/integration-read.service", async (original) => ({ ...await original<object>(), readIntegrationNeedsDecisionTimeline: vi.fn() }));
vi.mock("@/lib/services/timeline-source-evidence.service", () => ({ readTimelineSourceEvidence: vi.fn() }));

const context = (scopes = ["cadence.occurrences.write", "cadence.read"]) => ({ userId: "user-a", supabase: {}, now: new Date("2026-11-25T15:00:00Z"),
  tokenExpiresAt: new Date(), actor: { channel: "mcp", clientId: "client", clientLabel: "Test", grantId: "grant-a", grantedScopes: scopes } }) as unknown as IntegrationContext;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const occurrence = (n: number, date: string, extra: Record<string, unknown> = {}) => ({
  id: id(n), behavior_id: id(900), behavior_title: `Behavior ${n}`, category_name: null, local_date: date, timezone: "America/New_York",
  scheduled_for: `${date}T13:00:00Z`, effective_start_at: `${date}T13:00:00Z`, move: null,
  schedule: { kind: "exact", preset: null, start_time: "08:00", end_time: null, label: "8:00 AM" },
  status: "unresolved", status_label: "Unresolved", needs_decision: true, origin: "scheduled", added_by: null,
  completed_at: null, status_marked_at: null, note: null, parent_behavior_id: null, parent_title: null,
  updated_at: `${date}T12:00:00Z`, revision: `r${n}`, ...extra,
});
/** The Timeline's Needs decision days, oldest first as the resolver returns them. */
const timeline = (days: { local_date: string; occurrences: ReturnType<typeof occurrence>[] }[]) => ({
  timezone: "America/New_York", today_local_date: "2026-11-25", lookback_start_local_date: "2026-08-27",
  days: days.map((day) => ({ ...day, parent_groups: [], unresolvedCount: day.occurrences.filter((row) => row.status === "unresolved").length })),
  freshness: { as_of: "2026-11-25T15:00:00Z", occurrences_generated_through: "2026-12-25" },
});
const dates = (page: { days: readonly { local_date: string }[] }) => page.days.map((day) => day.local_date);
const activity = () => vi.mocked(recordIntegrationActivity).mock.calls.map((call) => call[1]);
const show = showNeedsDecisionTool.run;

beforeEach(() => {
  vi.mocked(consumeMcpRateLimit).mockResolvedValue({ allowed: true, limit: 120, remaining: 119, resetAt: "", retryAfterSeconds: 1 });
  vi.mocked(recordIntegrationActivity).mockResolvedValue();
  vi.mocked(readTimelineSourceEvidence).mockResolvedValue({});
  vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline([
    { local_date: "2026-11-18", occurrences: [occurrence(3, "2026-11-18")] },
    { local_date: "2026-11-19", occurrences: [occurrence(4, "2026-11-19")] },
    { local_date: "2026-11-24", occurrences: [occurrence(1, "2026-11-24"), occurrence(2, "2026-11-24")] },
  ]) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe("getIntegrationNeedsDecision (Ticket 434)", () => {
  it("pages days newest first, and the next page starts where the last one ended", async () => {
    const first = await getIntegrationNeedsDecision(context(), { max_days: 2 });
    expect(dates(first)).toEqual(["2026-11-24", "2026-11-19"]);
    expect(first).toMatchObject({ total_count: 4, truncated: false, before_local_date: null, has_more_days: true, next_before_local_date: "2026-11-19" });
    const second = await getIntegrationNeedsDecision(context(), { max_days: 2, before_local_date: first.next_before_local_date! });
    expect(dates(second)).toEqual(["2026-11-18"]);
    // The count stays the whole lookback's, so the view's remaining line never drops on paging.
    expect(second).toMatchObject({ total_count: 4, before_local_date: "2026-11-19", has_more_days: false, next_before_local_date: null });
  });

  it("returns five days unless asked for more or fewer", async () => {
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline(
      Array.from({ length: 7 }, (_, index) => ({ local_date: `2026-11-1${index}`, occurrences: [occurrence(index + 1, `2026-11-1${index}`)] }))) as never);
    expect((await getIntegrationNeedsDecision(context(), {})).days).toHaveLength(5);
    expect((await getIntegrationNeedsDecision(context(), { max_days: 7 })).days).toHaveLength(7);
  });

  it("counts only Unresolved items, and keeps an item decided today in its day", async () => {
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline([
      { local_date: "2026-11-24", occurrences: [occurrence(1, "2026-11-24"), occurrence(2, "2026-11-24", { status: "completed", status_label: "Completed", needs_decision: false })] },
    ]) as never);
    vi.mocked(readTimelineSourceEvidence).mockResolvedValue({ [id(2)]: { fromConnector: true, source: "hevy", sourceLabel: "Hevy" } } as never);
    const page = await getIntegrationNeedsDecision(context(), {});
    expect(page.total_count).toBe(1);
    expect(page.days[0]!.occurrences.map((row) => [row.status, row.connector_completion])).toEqual([
      ["unresolved", null], ["completed", { source: "hevy", source_label: "Hevy" }]]);
  });

  it("caps the count at 100 and says more exist", async () => {
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline([
      { local_date: "2026-11-24", occurrences: Array.from({ length: 101 }, (_, index) => occurrence(index + 1, "2026-11-24")) }]) as never);
    expect(await getIntegrationNeedsDecision(context(), {})).toMatchObject({ total_count: 100, truncated: true });
  });
});

describe("show_needs_decision (Ticket 434)", () => {
  it("returns the validated page, with the grant's scopes in _meta only, and records one read", async () => {
    const result = await show(context(), {});
    if (!result.ok) throw new Error("expected a page");
    expect(validateAgainstSchema(SHOW_NEEDS_DECISION_OUTPUT_SCHEMA, result.value).ok).toBe(true);
    expect(result.meta).toEqual({ "com.cadence-me/granted_scopes": ["cadence.read", "cadence.occurrences.write"] });
    expect(JSON.stringify(result.value)).not.toContain("cadence.read");
    expect(consumeMcpRateLimit).toHaveBeenCalledExactlyOnceWith("grant-a", "read");
    expect(activity()).toEqual([{ operation: "show_needs_decision", targetIds: [], outcome: "success", errorCode: null }]);
  });

  it("describes a read tool that links to its view", () => {
    expect(showNeedsDecisionTool.descriptor()).toMatchObject({ name: "show_needs_decision", title: "Show Needs decision",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      securitySchemes: [{ type: "oauth2", scopes: ["cadence.read"] }],
      _meta: { ui: { resourceUri: "ui://cadence/needs-decision/v1.html" } } });
  });

  it("closes every output object and names no excluded data class", () => {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== "object") return;
      const { properties, additionalProperties } = node as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      if (properties) {
        expect(additionalProperties, Object.keys(properties).join()).toBe(false);
        for (const key of Object.keys(properties)) {
          for (const fragment of [...INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, "location", "leave", "period", "duration", "tracked"]) {
            expect(key.includes(fragment), `${key} contains ${fragment}`).toBe(false);
          }
        }
      }
      Object.values(node).forEach(walk);
    };
    walk(SHOW_NEEDS_DECISION_OUTPUT_SCHEMA);
  });

  it("refuses a result that carries a field outside the projection", async () => {
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline([
      { local_date: "2026-11-24", occurrences: [occurrence(1, "2026-11-24", { leave_time: "12:40" })] }]) as never);
    const result = await show(context(), {});
    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(JSON.stringify(result)).not.toContain("12:40");
  });

  it.each([[{ max_days: 0 }], [{ max_days: 15 }], [{ max_days: "5" }], [{ before_local_date: "2026-02-30" }], [{ date: "2026-11-24" }]])("rejects input %j without reading", async (input) => {
    expect(await show(context(), input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(readIntegrationNeedsDecisionTimeline).not.toHaveBeenCalled();
  });

  it("needs cadence.read, honors the read limit, and maps a read failure to a declared code", async () => {
    expect(await show(context(["cadence.occurrences.write"]), {})).toMatchObject({ ok: false, error: { code: "insufficient_scope" } });
    vi.mocked(consumeMcpRateLimit).mockResolvedValueOnce({ allowed: false, limit: 120, remaining: 0, resetAt: "", retryAfterSeconds: 9 });
    expect(await show(context(), {})).toMatchObject({ ok: false, error: { code: "rate_limited", retry_after_seconds: 9 } });
    expect(readIntegrationNeedsDecisionTimeline).not.toHaveBeenCalled();
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockRejectedValueOnce(new IntegrationReadError("limit_exceeded" as never, "private detail"));
    const failed = await show(context(), {});
    expect(failed).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(JSON.stringify(failed)).not.toContain("private detail");
  });

  it("returns fewer days instead of an error when long notes pass the response limit", async () => {
    const long = "x".repeat(45_000);
    vi.mocked(readIntegrationNeedsDecisionTimeline).mockResolvedValue(timeline(
      ["2026-11-20", "2026-11-22", "2026-11-24"].map((date, index) => ({ local_date: date, occurrences: [occurrence(index + 1, date, { note: long })] }))) as never);
    const result = await show(context(), {});
    if (!result.ok) throw new Error("expected a page");
    expect(result.value).toMatchObject({ total_count: 3, has_more_days: true, next_before_local_date: "2026-11-22" });
    expect((result.value as { days: { local_date: string }[] }).days.map((day) => day.local_date)).toEqual(["2026-11-24", "2026-11-22"]);
  });

  it("never drops the only day, so the caller gets the too-large error and not an empty page", () => {
    const page = FIXTURE_NEEDS_DECISION.allDecided();
    expect(fitPage(page, 10)).toBe(page);
  });

  it("matches the mock server's pages, so the view tests run against the same shape", () => {
    for (const [name, build] of Object.entries(FIXTURE_NEEDS_DECISION)) {
      const checked = validateAgainstSchema(SHOW_NEEDS_DECISION_OUTPUT_SCHEMA, createNeedsDecisionServer(build()).open().structuredContent);
      expect(checked.ok ? [] : checked.issues, name).toEqual([]);
    }
  });
});
