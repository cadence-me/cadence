import { ArrowDown, ArrowUp, X } from "lucide-react";
import type { Altitude, LayerDef } from "../types";

interface LayersSidebarProps {
  altitude: Altitude;
  layers: LayerDef[];
  countsByLayer: Record<string, number>;
  spotlightLayerId: string | null;
  onSelectLayer: (layerId: string | null) => void;
  onStepLayer: (delta: -1 | 1) => void;
}

const LEGEND_ITEMS = [
  { label: "App / input", fill: "var(--ramp-blue-fill)", stroke: "var(--ramp-blue-stroke)" },
  { label: "Domain / rules", fill: "var(--ramp-teal-fill)", stroke: "var(--ramp-teal-stroke)" },
  { label: "Advisor / AI", fill: "var(--ramp-coral-fill)", stroke: "var(--ramp-coral-stroke)" },
  { label: "Gate / sync", fill: "var(--ramp-amber-fill)", stroke: "var(--ramp-amber-stroke)" },
  { label: "Data store", fill: "var(--ramp-gray-fill)", stroke: "var(--ramp-gray-stroke)" },
  { label: "Public output", fill: "var(--ramp-green-fill)", stroke: "var(--ramp-green-stroke)" },
];

export function LayersSidebar({
  altitude,
  layers,
  countsByLayer,
  spotlightLayerId,
  onSelectLayer,
  onStepLayer,
}: LayersSidebarProps) {
  const heading =
    altitude === 0
      ? "Boundary zones"
      : altitude === 1
        ? "Architecture layers"
        : "Internal feature layers";

  return (
    <aside className="arch-sidebar" aria-label={heading}>
      <div className="arch-sidebar-header">
        <h2 className="arch-sidebar-title">{heading}</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className="arch-btn arch-btn-icon"
            onClick={() => onStepLayer(-1)}
            title="Step up one layer (↑)"
            aria-label="Step up one layer"
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            className="arch-btn arch-btn-icon"
            onClick={() => onStepLayer(1)}
            title="Step down one layer (↓)"
            aria-label="Step down one layer"
          >
            <ArrowDown size={12} />
          </button>
          {spotlightLayerId && (
            <button
              type="button"
              className="arch-btn arch-btn-icon"
              onClick={() => onSelectLayer(null)}
              title="Clear layer spotlight"
              aria-label="Clear layer spotlight"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="arch-sidebar-scroll">
        {layers.map((layer) => {
          const active = spotlightLayerId === layer.id;
          const count = countsByLayer[layer.id] ?? 0;
          return (
            <button
              key={layer.id}
              type="button"
              className="arch-layer-card"
              data-active={active ? "true" : "false"}
              onClick={() => onSelectLayer(active ? null : layer.id)}
            >
              <div className="arch-layer-card-top">
                <span className="arch-layer-card-title">{layer.title}</span>
                <span className="arch-count-badge">{count}</span>
              </div>
              <div className="arch-layer-card-desc">{layer.explanation}</div>
            </button>
          );
        })}
      </div>

      <div className="arch-sidebar-footer">
        <div className="arch-legend-grid">
          {LEGEND_ITEMS.map((item) => (
            <div key={item.label} className="arch-legend-item">
              <span
                className="arch-legend-swatch"
                style={{ background: item.fill, borderColor: item.stroke }}
              />
              <span>{item.label}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, paddingTop: 4 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <span
              style={{
                width: 16,
                height: 0,
                borderTop: "1.5px solid var(--edge-control)",
                display: "inline-block",
              }}
            />
            <span>Outbound / flow</span>
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <span
              style={{
                width: 16,
                height: 0,
                borderTop: "1.5px dashed var(--edge-feedback)",
                display: "inline-block",
              }}
            />
            <span>Inbound / return</span>
          </span>
        </div>
      </div>
    </aside>
  );
}
