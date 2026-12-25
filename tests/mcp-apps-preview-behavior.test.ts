// Ticket 435: the `preview_behavior` transport tool. The create and update rules run for
// real over mocked repositories; nothing may be written.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, validateAgainstSchema, validateOperationInput } from "@cadence/core/integration";
import { getProfileTimezone, listBehaviorCategories, listUserBehaviors } from "@/lib/db/behaviors.repo";
import { recordIntegrationActivity } from "@/lib/db/integration.repo";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { PREVIEW_BEHAVIOR_OUTPUT_SCHEMA, previewBehaviorTool, type PreviewBehaviorOutput } from "@/lib/mcp/apps/preview-behavior";
import { consumeMcpRateLimit } from "@/lib/services/oauth/server";
import { FIXTURE_PROPOSALS } from "@/packages/mcp-views/src/fixtures";
import { createPreviewServer } from "@/packages/mcp-views/src/mock-servers";

vi.mock("@/lib/services/oauth/server", () => ({ consumeMcpRateLimit: vi.fn() }));
vi.mock("@/lib/db/integration.repo", async (original) => ({ ...await original<object>(), recordIntegrationActivity: vi.fn() }));
vi.mock("@/lib/db/behaviors.repo", async (original) => ({
  ...await original<object>(), listUserBehaviors: vi.fn(), getProfileTimezone: vi.fn(), listBehaviorCategories: vi.fn(),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [GYM, SKIN, CLEANSER, HEALTH] = [id(1), id(2), id(3), id(90)];
const STAMP = "2026-11-01T12:00:00+00:00";
// Any call through the client is a write or an unmocked read, so it fails the test.
const supabase = new Proxy({}, { get: (_, key) => { throw new Error(`supabase.${String(key)} was used`); } });
const context = (scopes = ["cadence.read"]) => ({ userId: "user-a", supabase, now: new Date("2026-11-25T15:00:00Z"), tokenExpiresAt: new Date(),
  actor: { channel: "mcp", clientId: "client", clientLabel: "Test", grantId: "grant-a", grantedScopes: scopes } }) as unknown as IntegrationContext;

function row(n: number, title: string, rule: object, time: string, extra: Record<string, unknown> = {}) {
  const base = { user_id: "user-a", behavior_id: id(n), created_at: STAMP, updated_at: STAMP };
  const slot = { ...base, id: id(n + 200), behavior_schedule_id: id(n + 100), kind: "exact", preset: null, start_time: `${time}:00`, end_time: null, sort_order: 0 };
  return {
    id: id(n), user_id: "user-a", title, description: "PRIVATE-DESCRIPTION", where_kind: "place", location_text: "PRIVATE-PLACE", category_id: HEALTH,
    category: { id: HEALTH, name: "Health" }, recurrence_rule: rule, scheduled_time: `${time}:00`, timezone: "America/New_York", default_duration_minutes: 60,
    browser_reminder_enabled: true, email_reminder_enabled: false, reminder_offset_minutes: 0, active: true, archived_at: null, archive_notes: [],
    is_opportunity: false, parent_behavior_id: null, sub_behavior_sort_order: 0, inherit_parent_schedule: false, current_configuration_event_id: null,
    end_on: null, end_time: null, pause_from_on: null, pause_from_time: null, pause_back_on: null, auto_archived_at: null, routine_schedule: null,
    created_at: STAMP, updated_at: STAMP, schedules: [{ ...base, id: id(n + 100), recurrence_rule: rule, sort_order: 0, schedule_slots: [slot] }],
    schedule_slots: [slot], ...extra,
  };
}
const WEEKLY = { frequency: "weekly", interval: 1, daysOfWeek: ["monday", "friday"] };
const DAILY = { frequency: "daily", interval: 1 };
const account = () => [
  row(1, "Gym", WEEKLY, "18:00"),
  row(2, "Skin routine", DAILY, "07:00"),
  row(3, "Cleanser", DAILY, "07:00", { parent_behavior_id: SKIN, inherit_parent_schedule: true }),
];
const daily = (...times: string[]) => [{ recurrence: { frequency: "daily", interval: 1 }, time_entries: times.map((start_time) => ({ kind: "exact", start_time })) }];

const run = (input: unknown, scopes?: string[]) => previewBehaviorTool.run(context(scopes), input);
async function preview(input: unknown): Promise<PreviewBehaviorOutput> {
  const result = await run(input);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value as PreviewBehaviorOutput;
}
const detail = (value: PreviewBehaviorOutput, field: string) => value.details.find((entry) => entry.field === field);
const changed = (value: PreviewBehaviorOutput) => value.details.filter((entry) => entry.changed).map((entry) => [entry.field, entry.previous, entry.value]);

beforeEach(() => {
  vi.mocked(consumeMcpRateLimit).mockResolvedValue({ allowed: true, limit: 120, remaining: 119, resetAt: "", retryAfterSeconds: 1 });
  vi.mocked(recordIntegrationActivity).mockResolvedValue();
  vi.mocked(listUserBehaviors).mockImplementation(async () => account() as never);
  vi.mocked(getProfileTimezone).mockResolvedValue("America/New_York");
  vi.mocked(listBehaviorCategories).mockResolvedValue([{ id: HEALTH, name: "Health" }] as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe("preview_behavior: a new Behavior", () => {
  it("shows a routine in plain words and returns the exact call that creates it", async () => {
    const create = { title: "  Morning skincare ", category_id: HEALTH, default_duration_minutes: 15, schedules: daily("07:30"),
      sub_behaviors: [{ title: "Cleanser" }, { title: "Serum", inherit_parent_schedule: false, schedules: daily("21:00") }] };
    const value = await preview({ create });
    expect(value).toMatchObject({ mode: "create", title: "Morning skincare", write: { tool: "create_behavior", arguments: create } });
    expect(value.details.map((entry) => [entry.field, entry.value])).toEqual([
      ["schedule", "Daily, 7:30 AM"], ["length", "15 min"], ["reminders", "Browser notifications, at scheduled start"], ["category", "Health"]]);
    expect(value.steps).toEqual([
      { title: "Cleanser", follows_parent: true, schedule: "Daily, 7:30 AM" }, { title: "Serum", follows_parent: false, schedule: "Daily, 9:00 PM" }]);
    expect(value.edit).toEqual({ title: "Morning skincare", start_time: "07:30", days_of_week: null, is_opportunity: null, schedules: create.schedules });
    expect(validateOperationInput("create_behavior", value.write.arguments).ok).toBe(true);
  });

  it("names the parent of a new step, whose schedule is the parent's to change", async () => {
    const value = await preview({ create: { title: "Toner", parent_behavior_id: SKIN } });
    expect(detail(value, "parent")?.value).toBe("Skin routine");
    expect(detail(value, "schedule")?.value).toBe("Daily, 7:00 AM");
    expect(value.edit).toMatchObject({ start_time: null, days_of_week: null, is_opportunity: null, schedules: null });
  });

  it("closes the time control for two times, and the opportunity control without a schedule", async () => {
    expect((await preview({ create: { title: "Vitamins", schedules: daily("08:00", "20:00") } })).edit).toMatchObject({ start_time: null, is_opportunity: false, schedules: null });
    const opportunity = await preview({ create: { title: "Call Mom", schedules: [], is_opportunity: true } });
    expect(detail(opportunity, "schedule")).toBeUndefined();
    expect(opportunity.edit.is_opportunity).toBeNull();
  });

  it("gives each proposal its own id", async () => {
    const create = { title: "Read", schedules: daily("21:00") };
    expect((await preview({ create })).proposal_id).not.toBe((await preview({ create })).proposal_id);
  });

  it.each<[string, unknown, string]>([
    ["a repeated time", { create: { title: "A", schedules: daily("08:00", "08:00") } }, "invalid_input"],
    ["no schedule for a plain Behavior", { create: { title: "A", schedules: [] } }, "invalid_input"],
    ["an impossible time", { create: { title: "A", schedules: daily("25:00") } }, "invalid_input"],
    ["an end that has passed", { create: { title: "A", schedules: daily("08:00"), end_on: "2026-11-01" } }, "invalid_input"],
    ["a schedule on a step that follows its parent", { create: { title: "A", parent_behavior_id: SKIN, schedules: daily("08:00") } }, "invalid_input"],
    ["an unknown category", { create: { title: "A", schedules: daily("08:00"), category_id: id(91) } }, "not_found"],
    ["an unknown parent", { create: { title: "A", parent_behavior_id: id(77) } }, "not_found"],
    ["a step under a step", { create: { title: "A", parent_behavior_id: CLEANSER } }, "invalid_state"],
    ["a place, which the view does not show", { create: { title: "A", schedules: daily("08:00"), location_text: "Home" } }, "invalid_input"],
    ["both shapes", { create: { title: "A", schedules: daily("08:00") }, update: { behavior_id: GYM, title: "B" } }, "invalid_input"],
    ["neither shape", {}, "invalid_input"],
    ["an update with no field", { update: { behavior_id: GYM } }, "invalid_input"],
    ["an update of an unknown Behavior", { update: { behavior_id: id(77), title: "B" } }, "not_found"],
    ["a routine made an opportunity", { update: { behavior_id: SKIN, is_opportunity: true } }, "invalid_state"],
  ])("refuses %s before anything renders", async (_, input, code) => {
    expect(await run(input)).toMatchObject({ ok: false, error: { code } });
  });
});

describe("preview_behavior: a change", () => {
  it("lists each changed part with its earlier value and pins the revision it was compared with", async () => {
    const value = await preview({ update: { behavior_id: GYM, title: "Gym session", default_duration_minutes: null, end_on: "2026-12-31", end_time: "18:30" } });
    expect(value.mode).toBe("update");
    expect(changed(value)).toEqual([["title", "Gym", "Gym session"], ["length", "60 min", null], ["ends", null, "December 31, 2026 at 6:30 PM"]]);
    expect(value.write).toMatchObject({ tool: "update_behavior", arguments: { behavior_id: GYM, expected_revision: "2026-11-01T12:00:00Z" } });
    expect(validateOperationInput("update_behavior", value.write.arguments).ok).toBe(true);
  });

  it("offers the stored schedule for editing, with its ids, when the change leaves it out", async () => {
    const value = await preview({ update: { behavior_id: GYM, title: "Gym session" } });
    expect(value.edit).toMatchObject({ start_time: "18:00", days_of_week: ["monday", "friday"] });
    expect(value.edit.schedules).toEqual([{ id: id(101), recurrence: { frequency: "weekly", interval: 1, days_of_week: ["monday", "friday"] },
      time_entries: [{ id: id(201), kind: "exact", start_time: "18:00" }] }]);
    const moved = await preview({ update: { behavior_id: GYM, schedules: value.edit.schedules!.map((schedule) => ({ ...schedule, time_entries: [{ id: id(201), kind: "exact", start_time: "19:00" }] })) } });
    expect(changed(moved)).toEqual([["schedule", "Weekly on Monday, Friday, 6:00 PM", "Weekly on Monday, Friday, 7:00 PM"]]);
  });

  it("shows that a parent's new schedule reaches the steps that follow it", async () => {
    const value = await preview({ update: { behavior_id: SKIN, schedules: daily("06:15") } });
    expect(value.steps).toEqual([{ title: "Cleanser", follows_parent: true, schedule: "Daily, 6:15 AM" }]);
  });

  it("marks nothing changed when Cadence already holds the values", async () => {
    expect(changed(await preview({ update: { behavior_id: GYM, title: "Gym" } }))).toEqual([]);
  });

  it("never returns the stored place", async () => {
    expect(JSON.stringify(await preview({ update: { behavior_id: GYM, title: "Gym session" } }))).not.toContain("PRIVATE-PLACE");
  });
});

describe("preview_behavior: the tool", () => {
  it("is a read tool linked to its view, records one read and needs only cadence.read", async () => {
    expect(previewBehaviorTool.descriptor()).toMatchObject({ name: "preview_behavior",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      securitySchemes: [{ type: "oauth2", scopes: ["cadence.read"] }], _meta: { ui: { resourceUri: "ui://cadence/behavior-preview/v1.html" } } });
    const result = await run({ create: { title: "Read", schedules: daily("21:00") } }, ["cadence.behaviors.write", "cadence.read"]);
    expect(result).toMatchObject({ ok: true, meta: { "com.cadence-me/granted_scopes": ["cadence.read", "cadence.behaviors.write"] } });
    expect(consumeMcpRateLimit).toHaveBeenCalledExactlyOnceWith("grant-a", "read");
    expect(vi.mocked(recordIntegrationActivity).mock.calls.map((call) => call[1])).toEqual([{ operation: "preview_behavior", targetIds: [], outcome: "success", errorCode: null }]);
    expect(await run({}, [])).toMatchObject({ ok: false, error: { code: "insufficient_scope" } });
  });

  it("hides an unexpected failure's text", async () => {
    vi.mocked(listUserBehaviors).mockRejectedValueOnce(new Error("private detail"));
    const failed = await run({ create: { title: "Read", schedules: daily("21:00") } });
    expect(failed).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(JSON.stringify(failed)).not.toContain("private detail");
  });

  it("closes every output object and names no excluded data class", () => {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== "object") return;
      const { properties, additionalProperties } = node as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      if (properties) {
        expect(additionalProperties, Object.keys(properties).join()).toBe(false);
        for (const key of Object.keys(properties)) {
          for (const fragment of [...INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, "location", "leave", "tracked"]) {
            expect(key.includes(fragment), `${key} contains ${fragment}`).toBe(false);
          }
        }
      }
      Object.values(node).forEach(walk);
    };
    walk(PREVIEW_BEHAVIOR_OUTPUT_SCHEMA);
  });

  it("matches the mock server's previews, so the view tests run against the same shape", () => {
    for (const [name, build] of Object.entries(FIXTURE_PROPOSALS)) {
      const checked = validateAgainstSchema(PREVIEW_BEHAVIOR_OUTPUT_SCHEMA, createPreviewServer(build()).open().structuredContent);
      expect(checked.ok ? [] : checked.issues, name).toEqual([]);
    }
  });
});
