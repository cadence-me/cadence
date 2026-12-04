import { memo } from "react";
import { EdgeLabelRenderer, type EdgeProps } from "@xyflow/react";
import type { EdgeKind } from "../types";

export interface OrthogonalElkEdgeData {
  [key: string]: unknown;
  svgPath: string;
  labelX: number;
  labelY: number;
  label: string;
  codeLabel: string;
  kind: EdgeKind;
  showCodeNames: boolean;
  dimmed: boolean;
  highlighted: boolean;
  isSelected: boolean;
  lane?: "outbound" | "inbound";
  onSelectEdge?: (edgeId: string) => void;
}

function OrthogonalElkEdgeComponent({ id, data }: EdgeProps) {
  const edgeData = data as OrthogonalElkEdgeData | undefined;
  if (!edgeData || !edgeData.svgPath) return null;

  const isFeedback = edgeData.kind === "feedback" || edgeData.lane === "inbound";
  const isActive = edgeData.highlighted || edgeData.isSelected;

  let stroke = "var(--edge-neutral)";
  let markerId = "url(#cadence-chevron-neutral)";

  if (isActive) {
    stroke = "var(--accent)";
    markerId = "url(#cadence-chevron-accent)";
  } else if (isFeedback) {
    stroke = "var(--edge-feedback)";
    markerId = "url(#cadence-chevron-feedback)";
  } else if (edgeData.kind === "control") {
    stroke = "var(--edge-control)";
    markerId = "url(#cadence-chevron-control)";
  }

  const displayLabel = edgeData.showCodeNames ? edgeData.codeLabel : edgeData.label;

  return (
    <>
      {/* Wide invisible hit target for easy edge selection */}
      <path
        d={edgeData.svgPath}
        fill="none"
        stroke="transparent"
        strokeWidth={14}
        style={{ cursor: "pointer" }}
        onClick={() => edgeData.onSelectEdge?.(id)}
      />
      <path
        id={id}
        d={edgeData.svgPath}
        fill="none"
        stroke={stroke}
        strokeWidth={isActive ? 2 : 1.35}
        strokeDasharray={isFeedback ? "5 4" : undefined}
        strokeLinecap="round"
        strokeLinejoin="round"
        markerEnd={markerId}
        style={{
          opacity: edgeData.dimmed ? 0.16 : 1,
          transition: "opacity 160ms ease, stroke 140ms ease",
          pointerEvents: "none",
        }}
      />
      {displayLabel && (
        <EdgeLabelRenderer>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              edgeData.onSelectEdge?.(id);
            }}
            className="arch-edge-pill nodrag nopan"
            data-code={edgeData.showCodeNames ? "true" : "false"}
            data-feedback={isFeedback ? "true" : "false"}
            data-active={isActive ? "true" : "false"}
            data-dimmed={edgeData.dimmed ? "true" : "false"}
            title={
              edgeData.showCodeNames
                ? `${edgeData.label} (${edgeData.codeLabel})`
                : `${edgeData.label} — ${edgeData.codeLabel}`
            }
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${edgeData.labelX}px, ${edgeData.labelY}px)`,
            }}
          >
            {displayLabel}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const OrthogonalElkEdge = memo(OrthogonalElkEdgeComponent);

export function OpenChevronMarkers() {
  const markers = [
    { id: "cadence-chevron-neutral", color: "var(--edge-neutral)" },
    { id: "cadence-chevron-control", color: "var(--edge-control)" },
    { id: "cadence-chevron-feedback", color: "var(--edge-feedback)" },
    { id: "cadence-chevron-accent", color: "var(--accent)" },
  ];

  return (
    <svg
      aria-hidden="true"
      style={{ position: "absolute", width: 0, height: 0, pointerEvents: "none" }}
    >
      <defs>
        {markers.map((marker) => (
          <marker
            key={marker.id}
            id={marker.id}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="9"
            markerHeight="9"
            orient="auto-start-reverse"
            markerUnits="userSpaceOnUse"
          >
            <path
              d="M2 1L8 5L2 9"
              fill="none"
              stroke={marker.color}
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
        ))}
      </defs>
    </svg>
  );
}
