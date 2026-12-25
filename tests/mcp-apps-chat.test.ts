// Tickets 376 and 434 to 436: a view tool is a transport tool outside the contract registry, so
// Cadence Chat, which builds its tools from the registry, neither lists nor executes it, with
// `CADENCE_MCP_APPS` on or off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ day: vi.fn(), needsDecision: vi.fn(), behaviorPreview: vi.fn(), adherence: vi.fn(), rateLimit: vi.fn(), activity: vi.fn() }));
vi.mock("@/lib/services/integration-day.service", () => ({ getIntegrationDay: mocks.day }));
vi.mock("@/lib/services/integration-needs-decision.service", () => ({ getIntegrationNeedsDecision: mocks.needsDecision }));
vi.mock("@/lib/services/integration-behavior-preview.service", () => ({ getIntegrationBehaviorPreview: mocks.behaviorPreview }));
vi.mock("@/lib/services/integration-adherence.service", () => ({ getIntegrationAdherenceReview: mocks.adherence }));
vi.mock("@/lib/services/oauth/server", () => ({ consumeMcpRateLimit: mocks.rateLimit, consumeAgentRateLimit: mocks.rateLimit }));
vi.mock("@/lib/db/integration.repo", async (original) => ({
  ...(await original<typeof import("@/lib/db/integration.repo")>()), recordIntegrationActivity: mocks.activity,
}));
vi.mock("@/lib/services/model-armor.service", () => ({
  screenExternalCalendarTextWithModelArmor: async ({ text }: { text: string }) => ({ text, blocked: false }),
}));

import { INTEGRATION_OPERATION_NAMES, isIntegrationOperationName, resolveOperationName } from "@cadence/core/integration";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { MCP_APPS_TOOL_NAMES } from "@/lib/mcp/apps/config";
import { mcpListedTools } from "@/lib/mcp/server";
import { createLiveChatExecutor } from "@/lib/services/chat/chat-executor";
import { buildChatToolDefinitions, CHAT_TOOL_SUBJECT, isChatWrite, type ChatToolName } from "@/lib/services/chat/chat-tools";

const ALL_ON = { notes: true, googleCalendar: true, outlookCalendar: true, icloudCalendar: true, hevy: true };
const context = { userId: "u", supabase: {}, now: new Date("2026-11-25T15:00:00Z"), tokenExpiresAt: new Date(),
  actor: { channel: "chat", clientId: "chat", clientLabel: "Cadence Chat", grantId: "grant-chat", grantedScopes: ["cadence.read", "cadence.occurrences.write", "cadence.behaviors.write"] } } as unknown as IntegrationContext;

beforeEach(() => {
  mocks.rateLimit.mockResolvedValue({ allowed: true, limit: 120, remaining: 119, resetAt: "", retryAfterSeconds: 1 });
  mocks.activity.mockResolvedValue(undefined);
  mocks.day.mockResolvedValue({ local_date: "2026-11-25" });
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe.each([["on", "true"], ["off", ""]])("Cadence Chat with CADENCE_MCP_APPS %s", (_label, value) => {
  beforeEach(() => { vi.stubEnv("CADENCE_MCP_APPS", value); });

  it.each(MCP_APPS_TOOL_NAMES)("does not list %s", (viewTool) => {
    for (const alongside of [true, false]) {
      const names = buildChatToolDefinitions(ALL_ON, { alongside }).map((tool) => tool.name as string);
      expect(names).not.toContain(viewTool);
      expect(names.some((name) => name.includes("view_resource"))).toBe(false);
      // Chat still offers every registry tool.
      for (const name of INTEGRATION_OPERATION_NAMES) expect(names).toContain(name);
    }
    expect((CHAT_TOOL_SUBJECT as Record<string, unknown>)[viewTool]).toBeUndefined();
    expect(isChatWrite(viewTool)).toBe(false);
  });

  it.each(MCP_APPS_TOOL_NAMES)("does not execute %s when a model names it anyway", async (viewTool) => {
    const executor = createLiveChatExecutor({ context, sources: ALL_ON, today: () => "2026-11-25", timezone: "America/New_York",
      reads: { calendarEvents: async () => ({ events: [], sources: [] }), workouts: async () => ({ workouts: [], sources: [] }) } as never });
    // The executor has no branch for the name. Whether it refuses or throws, it returns no data.
    const outcome = await executor(viewTool as ChatToolName, {}, { idempotencyKey: null })
      .then((result) => result, () => ({ ok: false as const }));
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain("2026-11-25");
    expect(mocks.day).not.toHaveBeenCalled();
    expect(mocks.needsDecision).not.toHaveBeenCalled();
    expect(mocks.behaviorPreview).not.toHaveBeenCalled();
    expect(mocks.adherence).not.toHaveBeenCalled();
    // No activity row is written under Chat's grant.
    expect(mocks.activity.mock.calls.every((call) => call[1].outcome !== "success")).toBe(true);
  });

  it.each(MCP_APPS_TOOL_NAMES)("keeps %s out of the registry that Chat and the contract share", (viewTool) => {
    expect(isIntegrationOperationName(viewTool)).toBe(false);
    expect(resolveOperationName(viewTool)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

describe("the view tools on the MCP endpoint and in Chat", () => {
  it("are listed by the MCP endpoint with the flag on while Chat's list stays the same", () => {
    vi.stubEnv("CADENCE_MCP_APPS", "");
    const chatOff = JSON.stringify(buildChatToolDefinitions(ALL_ON));
    vi.stubEnv("CADENCE_MCP_APPS", "true");
    expect(mcpListedTools().map((tool) => tool.name).slice(-MCP_APPS_TOOL_NAMES.length)).toEqual([...MCP_APPS_TOOL_NAMES]);
    expect(JSON.stringify(buildChatToolDefinitions(ALL_ON))).toBe(chatOff);
  });
});
