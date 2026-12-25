/**
 * MCP Apps trial (Ticket 376, D36; Tickets 434 to 437, D44): the flag and the fixed names. The
 * view tools and the view resources live in the transport layer, outside the contract registry.
 */

export const MCP_APPS_EXTENSION = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
/** A breaking view change gets a new URI (`docs/qa/2026-11-26-mcp-apps-spike.md`). */
export const DAY_VIEW_URI = "ui://cadence/day/v1.html";
/** The Day view `show_day` opens. v1 stays served for a host that still holds the older descriptor. */
export const DAY_VIEW_V2_URI = "ui://cadence/day/v2.html";
export const SHOW_DAY_TOOL_NAME = "show_day";
export const NEEDS_DECISION_VIEW_URI = "ui://cadence/needs-decision/v1.html";
export const SHOW_NEEDS_DECISION_TOOL_NAME = "show_needs_decision";
export const BEHAVIOR_PREVIEW_VIEW_URI = "ui://cadence/behavior-preview/v1.html";
export const PREVIEW_BEHAVIOR_TOOL_NAME = "preview_behavior";
export const ADHERENCE_VIEW_URI = "ui://cadence/adherence/v1.html";
export const SHOW_ADHERENCE_TOOL_NAME = "show_adherence";
/** The transport tools in the order `tools/list` appends them after the registry. */
export const MCP_APPS_TOOL_NAMES = Object.freeze([SHOW_DAY_TOOL_NAME, SHOW_NEEDS_DECISION_TOOL_NAME, PREVIEW_BEHAVIOR_TOOL_NAME, SHOW_ADHERENCE_TOOL_NAME] as const);
/** Result `_meta` key that carries the grant's scopes to the view, outside the model's context. */
export const GRANTED_SCOPES_META_KEY = "com.cadence-me/granted_scopes";
/** Largest view HTML `resources/read` serves, in UTF-8 bytes. A larger build is refused, never truncated. */
export const MCP_APP_RESOURCE_BYTE_CAP = 1_048_576;

/**
 * Labels for the activity row and the `cadence_mcp` log line. The activity table accepts
 * only `^[a-z][a-z0-9_]{0,63}$`, so the MCP method names (`resources/read`) cannot be used.
 */
export const MCP_APPS_READ_LABELS = Object.freeze({
  showDay: SHOW_DAY_TOOL_NAME,
  showNeedsDecision: SHOW_NEEDS_DECISION_TOOL_NAME,
  previewBehavior: PREVIEW_BEHAVIOR_TOOL_NAME,
  showAdherence: SHOW_ADHERENCE_TOOL_NAME,
  listResources: "list_view_resources",
  readResource: "read_view_resource",
} as const);

/** Server-only. Only the exact value `true` enables the trial; default off. */
export function mcpAppsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.CADENCE_MCP_APPS === "true";
}
