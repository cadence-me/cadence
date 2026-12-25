import { previewBehaviorTool } from "./preview-behavior";
import { showAdherenceTool } from "./show-adherence";
import { showDayTool } from "./show-day";
import { showNeedsDecisionTool } from "./show-needs-decision";
import type { ViewTool } from "./view-tool";

/** Every MCP Apps view tool, in the order `tools/list` appends them (`MCP_APPS_TOOL_NAMES`). */
export const VIEW_TOOLS: readonly ViewTool[] = [showDayTool, showNeedsDecisionTool, previewBehaviorTool, showAdherenceTool];
