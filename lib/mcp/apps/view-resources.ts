/**
 * MCP Apps view resources (Ticket 376, D36): `resources/list` and `resources/read` for the
 * views in `VIEWS`. View HTML is the only resource Cadence serves.
 *
 * Both methods need a grant with `cadence.read`, count against the per-grant read limit
 * and write one activity row. `resources/read` answers an exact known URI only.
 */
import { createIntegrationError, type IntegrationError } from "@cadence/core/integration";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { admitTransportRead, recordTransportRead } from "@/lib/integrations/transport-read";
import { ADHERENCE_VIEW_URI, BEHAVIOR_PREVIEW_VIEW_URI, DAY_VIEW_URI, DAY_VIEW_V2_URI, NEEDS_DECISION_VIEW_URI, MCP_APP_MIME_TYPE, MCP_APP_RESOURCE_BYTE_CAP, MCP_APPS_READ_LABELS } from "./config";
import { ADHERENCE_VIEW_HTML } from "./adherence-view-html";
import { BEHAVIOR_PREVIEW_VIEW_HTML } from "./behavior-preview-view-html";
import { DAY_VIEW_HTML } from "./day-view-html";
import { DAY_VIEW_V2_HTML } from "./day-v2-view-html";
import { NEEDS_DECISION_VIEW_HTML } from "./needs-decision-view-html";

type ViewUiMeta = { prefersBorder: boolean; csp: { connectDomains: string[]; resourceDomains: string[] } };
/** An explicit empty CSP: the view may connect to nothing and load nothing from outside itself. */
const viewUiMeta = (): ViewUiMeta => ({ prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } });

export type AppResourceDescriptor = {
  uri: string; name: string; title: string; description: string; mimeType: string; _meta: { ui: ViewUiMeta };
};
export type AppResourceContents = { uri: string; mimeType: string; text: string; _meta: { ui: ViewUiMeta } };

type View = Readonly<{ uri: string; name: string; title: string; description: string; html: string }>;

const VIEWS: readonly View[] = [
  { uri: DAY_VIEW_URI, name: "cadence-day", title: "Cadence day", html: DAY_VIEW_HTML,
    description: "The Cadence day view: one day's Occurrences with Completed, Not Completed and Note." },
  { uri: DAY_VIEW_V2_URI, name: "cadence-day-v2", title: "Cadence day", html: DAY_VIEW_V2_HTML,
    description: "The Cadence day view: one day's Occurrences with Completed, Not Completed, Note and Move, the day note, and opportunities to add to today." },
  { uri: NEEDS_DECISION_VIEW_URI, name: "cadence-needs-decision", title: "Cadence Needs decision", html: NEEDS_DECISION_VIEW_HTML,
    description: "The Cadence Needs decision view: earlier Unresolved Occurrences by date, with Completed, Not Completed and Note." },
  { uri: BEHAVIOR_PREVIEW_VIEW_URI, name: "cadence-behavior-preview", title: "Cadence Behavior preview", html: BEHAVIOR_PREVIEW_VIEW_HTML,
    description: "The Cadence Behavior preview: a proposed new or changed Behavior, with Create Behavior or Save changes." },
  { uri: ADHERENCE_VIEW_URI, name: "cadence-adherence", title: "Cadence adherence", html: ADHERENCE_VIEW_HTML,
    description: "The Cadence adherence view: a read-only review of a range of days, overall, per Behavior and by Period." },
];

export type ListAppResourcesResult = { ok: true; resources: AppResourceDescriptor[] } | { ok: false; error: IntegrationError };
export type ReadAppResourceResult = { ok: true; contents: AppResourceContents[] } | { ok: false; error: IntegrationError };

/** Descriptors only: no HTML travels in `resources/list`. */
export async function listAppResources(context: IntegrationContext): Promise<ListAppResourcesResult> {
  const refused = await admitTransportRead(context, MCP_APPS_READ_LABELS.listResources);
  if (refused) return { ok: false, error: refused };
  const unrecorded = await recordTransportRead(context, MCP_APPS_READ_LABELS.listResources, null);
  if (unrecorded) return { ok: false, error: unrecorded };
  return { ok: true, resources: VIEWS.map(({ uri, name, title, description }) =>
    ({ uri, name, title, description, mimeType: MCP_APP_MIME_TYPE, _meta: { ui: viewUiMeta() } })) };
}

/** The view HTML when it is within the byte cap; an error otherwise. Never a truncated document. */
export function viewHtml(html: string): { ok: true; html: string } | { ok: false; error: IntegrationError } {
  return Buffer.byteLength(html, "utf8") > MCP_APP_RESOURCE_BYTE_CAP
    ? { ok: false, error: createIntegrationError("internal_error", "The view is larger than its size limit, so Cadence did not send it.") }
    : { ok: true, html };
}

/** An exact known URI only. An unknown URI still counts as one read against the limit. */
export async function readAppResource(context: IntegrationContext, uri: unknown): Promise<ReadAppResourceResult> {
  const refused = await admitTransportRead(context, MCP_APPS_READ_LABELS.readResource);
  if (refused) return { ok: false, error: refused };
  const known = VIEWS.find((candidate) => candidate.uri === uri);
  const view = known ? viewHtml(known.html) : { ok: false as const, error: createIntegrationError("not_found", "No resource with that URI exists.") };
  const unrecorded = await recordTransportRead(context, MCP_APPS_READ_LABELS.readResource, view.ok ? null : view.error);
  if (unrecorded) return { ok: false, error: unrecorded };
  if (!view.ok) return { ok: false, error: view.error };
  return { ok: true, contents: [{ uri: known!.uri, mimeType: MCP_APP_MIME_TYPE, text: view.html, _meta: { ui: viewUiMeta() } }] };
}
