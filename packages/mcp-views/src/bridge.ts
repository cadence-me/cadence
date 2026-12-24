// A view's connection to its host, on @modelcontextprotocol/ext-apps. This is the only
// file that imports the SDK. It sends `ui/initialize`, receives the result of the tool
// that opened the view, proxies the server tools and reports the view's size.
import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";

import type { ConnectHost, ToolResult } from "./contract";

/**
 * Takes the host's theme, style variables and safe area. Host fonts are not applied:
 * they are CSS the host supplies and may name files the view must never request.
 */
function applyHostContext(context: McpUiHostContext | undefined): void {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  const insets = context.safeAreaInsets;
  if (insets) {
    const style = document.documentElement.style;
    for (const side of ["top", "right", "bottom", "left"] as const) {
      style.setProperty(`--day-safe-${side}`, `${Math.max(0, Number(insets[side]) || 0)}px`);
    }
  }
}

/**
 * Bounds how long a proxied tool call may stay pending before the view treats it as failed
 * and reads its data again. Prevents a host that intercepts HTTP 403 step-up without settling
 * `tools/call` (Ticket 389, VS Code Copilot) from leaving controls disabled for the SDK's
 * 60-second default.
 */
export const CALL_TOOL_TIMEOUT_MS = 15_000;

/** `name` is what the view tells the host it is, for example "Cadence day". */
export const connectHostBridge = (name: string): ConnectHost => async (handlers) => {
  const app = new App({ name, version: "1.0.0" });
  // Handlers are set before connecting, so the first tool result is not missed.
  app.ontoolresult = (params) => handlers.onResult(params as ToolResult);
  app.ontoolcancelled = () => handlers.onCancelled();
  app.onhostcontextchanged = (context) => applyHostContext(context);
  // No transport argument: the SDK picks the transport the host provides.
  await app.connect();
  applyHostContext(app.getHostContext());
  return {
    callTool: async (name, args) => (await app.callServerTool({ name, arguments: args }, { timeout: CALL_TOOL_TIMEOUT_MS })) as ToolResult,
    updateModelContext: async (text) => {
      await app.updateModelContext({ content: [{ type: "text", text }] });
    },
  };
};
