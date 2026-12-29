import type { RecordedActivitySourceV1_1 } from "@cadence/core/types/recorded-activity";
import type { SourceLinkFormState, SourceLinkMode, SourceLinkSaveResult } from "@/lib/services/source-links.service";

export type { RecordedActivitySourceV1_1, SourceLinkFormState, SourceLinkMode, SourceLinkSaveResult };

// Tickets 317 and 445: the browser side of Behavior completion connectors.
// Selector titles arrive live from the hosted route and are never cached or stored here.

export type CompletionConnectorDescriptor = Readonly<{
  source: RecordedActivitySourceV1_1;
  name: string;
  /** Provider's own mark, bundled unchanged (`public/brand/connector-icons-source.md`). */
  icon: string;
  activitySingular: string;
  activityPlural: string;
  selectorSingular: string;
  selectorPlural: string;
  chosenLabel: string;
  anyLabel: string;
}>;

/** Ordered registry of completion connectors shown under a Behavior's Connectors section. */
export const COMPLETION_CONNECTORS: readonly CompletionConnectorDescriptor[] = [
  {
    source: "hevy",
    name: "Hevy",
    icon: "/brand/hevy.png",
    activitySingular: "workout",
    activityPlural: "workouts",
    selectorSingular: "routine",
    selectorPlural: "routines",
    chosenLabel: "Chosen routines",
    anyLabel: "Any workout",
  },
];

export function completionConnector(source: RecordedActivitySourceV1_1): CompletionConnectorDescriptor {
  return COMPLETION_CONNECTORS.find((entry) => entry.source === source) ?? COMPLETION_CONNECTORS[0];
}

export type SourceLinkSaveInput = Readonly<{
  behaviorId: string;
  source: RecordedActivitySourceV1_1;
  mode: SourceLinkMode;
  selectorKeys: readonly string[];
}>;

export type SourceLinkCoordinator = Readonly<{
  getState(behaviorId: string, source: RecordedActivitySourceV1_1): Promise<SourceLinkFormState>;
  save(input: SourceLinkSaveInput): Promise<SourceLinkSaveResult>;
}>;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...init.headers } });
  } catch {
    throw Object.assign(new Error("network_unavailable"), { code: "network_unavailable" });
  }
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok || !value || typeof value !== "object" || "error" in value) {
    const code = value && typeof value === "object" && "error" in value && typeof value.error === "string" ? value.error : "provider_unavailable";
    throw Object.assign(new Error(code), { code });
  }
  return value as T;
}

export const webSourceLinkCoordinator: SourceLinkCoordinator = {
  getState(behaviorId, source) {
    return request(`/api/connectors/links?${new URLSearchParams({ behaviorId, source })}`);
  },
  save(input) {
    return request("/api/connectors/links", { method: "PUT",
      body: JSON.stringify({ behaviorId: input.behaviorId, source: input.source, mode: input.mode, selectorKeys: [...input.selectorKeys] }) });
  },
};
