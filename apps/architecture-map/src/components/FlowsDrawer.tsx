import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Pin, PinOff, Play, X } from "lucide-react";
import type {
  ActiveFlow,
  ArchitectureMapData,
  PinnedItem,
  SystemFlow,
  UserFlow,
} from "../types";

interface FlowsDrawerProps {
  data: ArchitectureMapData;
  activeFlow: ActiveFlow | null;
  pinnedItems: PinnedItem[];
  onClose: () => void;
  onSelectUserFlow: (flow: UserFlow) => void;
  onSelectSystemFlow: (flow: SystemFlow) => void;
  onTogglePinFlow: (category: "user" | "system", id: string, title: string) => void;
}

export function FlowsDrawer({
  data,
  activeFlow,
  pinnedItems,
  onClose,
  onSelectUserFlow,
  onSelectSystemFlow,
  onTogglePinFlow,
}: FlowsDrawerProps) {
  const [tab, setTab] = useState<"user" | "system">("user");
  const [userGrouping, setUserGrouping] = useState<"areas" | "journeys">("areas");
  const [query, setQuery] = useState("");
  const [expandedFlowId, setExpandedFlowId] = useState<string | null>(null);

  const normalizedQuery = query.trim().toLowerCase();

  const isPinned = (id: string) =>
    pinnedItems.some((item) => item.kind === "flow" && item.id === id);

  const filteredAreas = useMemo(() => {
    return data.userFlowAreas
      .map((area) => {
        const flows = data.userFlows.filter((flow) => {
          if (flow.areaId !== area.id) return false;
          if (!normalizedQuery) return true;
          if (
            flow.title.toLowerCase().includes(normalizedQuery) ||
            flow.subtitle.toLowerCase().includes(normalizedQuery) ||
            flow.featureId?.toLowerCase().includes(normalizedQuery)
          ) {
            return true;
          }
          return flow.interactionIds.some((intId) => {
            const int = data.interactionsById[intId];
            if (!int) return false;
            return (
              int.id.toLowerCase().includes(normalizedQuery) ||
              int.name.toLowerCase().includes(normalizedQuery) ||
              int.intent.toLowerCase().includes(normalizedQuery) ||
              int.triggers.some((t) => t.toLowerCase().includes(normalizedQuery))
            );
          });
        });
        return { area, flows };
      })
      .filter((entry) => entry.flows.length > 0);
  }, [data, normalizedQuery]);

  const filteredJourneys = useMemo(() => {
    return data.journeys.filter((journey) => {
      if (!normalizedQuery) return true;
      if (
        journey.title.toLowerCase().includes(normalizedQuery) ||
        journey.subtitle.toLowerCase().includes(normalizedQuery) ||
        journey.entryPoint?.toLowerCase().includes(normalizedQuery)
      ) {
        return true;
      }
      return journey.interactionIds.some((intId) => {
        const int = data.interactionsById[intId];
        return (
          int &&
          (int.id.toLowerCase().includes(normalizedQuery) ||
            int.name.toLowerCase().includes(normalizedQuery))
        );
      });
    });
  }, [data, normalizedQuery]);

  const filteredSystemFlows = useMemo(() => {
    return data.systemFlows.filter((flow) => {
      if (!normalizedQuery) return true;
      return (
        flow.title.toLowerCase().includes(normalizedQuery) ||
        flow.subtitle.toLowerCase().includes(normalizedQuery) ||
        flow.trigger.toLowerCase().includes(normalizedQuery) ||
        flow.steps.some(
          (step) =>
            step.title.toLowerCase().includes(normalizedQuery) ||
            step.caption.toLowerCase().includes(normalizedQuery) ||
            (step.codeNote ?? "").toLowerCase().includes(normalizedQuery),
        )
      );
    });
  }, [data.systemFlows, normalizedQuery]);

  const renderUserFlowCard = (flow: UserFlow) => {
    const isActive = activeFlow?.category === "user" && activeFlow.flow.id === flow.id;
    const isExpanded = expandedFlowId === flow.id || isActive;
    const pinned = isPinned(flow.id);

    return (
      <div
        key={flow.id}
        className="arch-flow-item"
        data-active={isActive ? "true" : "false"}
        style={{ gap: 6 }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
          <button
            type="button"
            onClick={() => onSelectUserFlow(flow)}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              textAlign: "left",
              flex: 1,
              minWidth: 0,
            }}
          >
            <div style={{ fontWeight: 500, fontSize: 12.5, color: "var(--ink)" }}>{flow.title}</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginTop: 2 }}>{flow.subtitle}</div>
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="arch-btn arch-btn-icon"
              onClick={() => onSelectUserFlow(flow)}
              title="Play flow on canvas"
              aria-label={`Play ${flow.title}`}
            >
              <Play size={11} />
            </button>
            <button
              type="button"
              className="arch-btn arch-btn-icon"
              data-active={pinned ? "true" : "false"}
              onClick={() => onTogglePinFlow("user", flow.id, flow.title)}
              title={pinned ? "Unpin flow" : "Pin flow to prompt"}
            >
              {pinned ? <PinOff size={11} /> : <Pin size={11} />}
            </button>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
            <span className="arch-count-badge">{flow.interactionCount} actions</span>
            <span className="arch-count-badge">{flow.steps.length} steps</span>
          </div>
          <button
            type="button"
            className="arch-btn arch-btn-ghost"
            style={{ padding: "2px 6px", fontSize: 11 }}
            onClick={() => setExpandedFlowId(isExpanded ? null : flow.id)}
          >
            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>{isExpanded ? "Hide INT handles" : "Show INT handles"}</span>
          </button>
        </div>

        {isExpanded && (
          <div
            style={{
              borderTop: "1px solid var(--line)",
              paddingTop: 7,
              marginTop: 2,
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            {flow.interactionIds.map((intId) => {
              const int = data.interactionsById[intId];
              if (!int) return null;
              return (
                <div
                  key={int.id}
                  style={{
                    fontSize: 11.5,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                    padding: "5px 7px",
                    borderRadius: 6,
                    background: "var(--bg)",
                    border: "1px solid var(--line)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                    <span style={{ fontWeight: 500, color: "var(--ink)" }}>{int.name}</span>
                    <span className="arch-code-pill">{int.id}</span>
                  </div>
                  <div style={{ color: "var(--ink-soft)" }}>{int.intent}</div>
                  {int.implementationPaths.length > 0 && (
                    <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-muted)" }}>
                      {int.implementationPaths[0]}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="arch-drawer" aria-label="Indexed flows">
      <div className="arch-drawer-header">
        <h2 className="arch-drawer-title">Flows & journeys</h2>
        <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close flows drawer">
          <X size={14} />
        </button>
      </div>

      <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="arch-segmented" style={{ width: "100%" }} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "user"}
            className="arch-seg-btn"
            style={{ flex: 1 }}
            data-active={tab === "user" ? "true" : "false"}
            onClick={() => setTab("user")}
          >
            User flows ({data.metrics.indexedInteractions})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "system"}
            className="arch-seg-btn"
            style={{ flex: 1 }}
            data-active={tab === "system" ? "true" : "false"}
            onClick={() => setTab("system")}
          >
            Behind the scenes ({data.systemFlows.length})
          </button>
        </div>

        <input
          type="search"
          className="arch-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            tab === "user"
              ? "Filter by feature, INT-*, control, or journey..."
              : "Filter sync, crons, OAuth, connectors..."
          }
          aria-label="Filter flows"
        />

        {tab === "user" && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5 }}>
            <span style={{ color: "var(--ink-soft)" }}>Group by:</span>
            <div className="arch-segmented">
              <button
                type="button"
                className="arch-seg-btn"
                data-active={userGrouping === "areas" ? "true" : "false"}
                onClick={() => setUserGrouping("areas")}
              >
                Features ({data.userFlows.length})
              </button>
              <button
                type="button"
                className="arch-seg-btn"
                data-active={userGrouping === "journeys" ? "true" : "false"}
                onClick={() => setUserGrouping("journeys")}
              >
                Journeys ({data.journeys.length})
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="arch-drawer-body">
        {tab === "user" && userGrouping === "areas" && (
          <>
            {filteredAreas.map(({ area, flows }) => (
              <div key={area.id} className="arch-section">
                <h3 className="arch-section-heading">
                  <span>{area.title}</span>
                  <span className="arch-count-badge">{flows.length}</span>
                </h3>
                <div style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{area.explanation}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {flows.map(renderUserFlowCard)}
                </div>
              </div>
            ))}
            {filteredAreas.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No user flows match “{query}”. Try a feature name or an INT- handle.
              </div>
            )}
          </>
        )}

        {tab === "user" && userGrouping === "journeys" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {filteredJourneys.map(renderUserFlowCard)}
            {filteredJourneys.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No UX journeys match “{query}”.
              </div>
            )}
          </div>
        )}

        {tab === "system" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filteredSystemFlows.map((flow) => {
              const isActive = activeFlow?.category === "system" && activeFlow.flow.id === flow.id;
              const pinned = isPinned(flow.id);
              return (
                <div
                  key={flow.id}
                  className="arch-flow-item"
                  data-active={isActive ? "true" : "false"}
                  style={{ gap: 6 }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => onSelectSystemFlow(flow)}
                      style={{
                        background: "transparent",
                        border: "none",
                        padding: 0,
                        textAlign: "left",
                        flex: 1,
                      }}
                    >
                      <div style={{ fontWeight: 500, fontSize: 12.5 }}>{flow.title}</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginTop: 2 }}>
                        {flow.subtitle}
                      </div>
                    </button>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="arch-btn arch-btn-icon"
                        onClick={() => onSelectSystemFlow(flow)}
                        title="Play flow on canvas"
                      >
                        <Play size={11} />
                      </button>
                      <button
                        type="button"
                        className="arch-btn arch-btn-icon"
                        data-active={pinned ? "true" : "false"}
                        onClick={() => onTogglePinFlow("system", flow.id, flow.title)}
                        title={pinned ? "Unpin flow" : "Pin flow to prompt"}
                      >
                        {pinned ? <PinOff size={11} /> : <Pin size={11} />}
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    Trigger: {flow.trigger}
                  </div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <span className="arch-code-pill">{flow.id}</span>
                    <span className="arch-count-badge">{flow.steps.length} steps</span>
                  </div>
                </div>
              );
            })}
            {filteredSystemFlows.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No behind-the-scenes flows match “{query}”.
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
