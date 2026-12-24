import {
  checkOperationScope, createIntegrationError, getIntegrationOperation,
  type IntegrationError, type IntegrationOperationName,
} from "@cadence/core/integration";
import { recordIntegrationActivity } from "@/lib/db/integration.repo";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import type { MoveCalendarBusy } from "@cadence/core/resolvers/move.resolver";
import { consumeAgentRateLimit, consumeMcpRateLimit } from "@/lib/services/oauth/server";
import { readOperationHandlers } from "./read";
import { writeOperationHandlers } from "./write";

const handlers = { ...readOperationHandlers, ...writeOperationHandlers };

/**
 * Server-side extras a first-party caller may pass; never part of an operation's input.
 * Chat (advisor Phase 5) passes today's calendar busy times so a move onto an event is
 * refused with `calendar_busy`, as the brief's apply path does, and an opportunity added at
 * a taken time is refused the same way. MCP passes none.
 */
export type McpOperationOptions = Readonly<{ calendarBusy?: readonly MoveCalendarBusy[]; replayOnly?: boolean }>;

export async function executeMcpOperation(name: IntegrationOperationName, context: IntegrationContext, input: unknown, options: McpOperationOptions = {}) {
  const operation = getIntegrationOperation(name);
  let error: IntegrationError | null = checkOperationScope(name, context.actor.grantedScopes);
  try {
    if (!error) {
      // Cadence's own agents keep their per-grant limits when MCP is turned off.
      const admission = context.actor.channel === "mcp"
        ? await consumeMcpRateLimit(context.actor.grantId, operation.access)
        : await consumeAgentRateLimit(context.actor.grantId, operation.access);
      if (!admission.allowed) error = createIntegrationError("rate_limited", "Too many requests. Retry after the indicated delay.", {
        retryAfterSeconds: admission.retryAfterSeconds,
      });
    }
    if (error) {
      await recordIntegrationActivity(context.supabase, { operation: name, targetIds: [],
        outcome: error.code === "insufficient_scope" ? "denied" : "rate_limited", errorCode: error.code });
      return { ok: false as const, error };
    }
    // Operations own output validation; writes also own transactional success and failure activity.
    const result = await handlers[name](context, input, options);
    if (operation.access === "read") {
      await recordIntegrationActivity(context.supabase, { operation: name, targetIds: [],
        outcome: result.ok ? "success" : result.error.code === "invalid_input" ? "invalid" : "error",
        errorCode: result.ok ? null : result.error.code });
    }
    return result;
  } catch {
    return { ok: false as const, error: createIntegrationError("service_unavailable", "Cadence could not finish this request. Retry with the same idempotency key.") };
  }
}
