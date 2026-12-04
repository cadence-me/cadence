import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ArrowDownRight } from "lucide-react";
import type { NodeKind, SurfaceTag } from "../types";

export interface ArchNodeData {
  [key: string]: unknown;
  id: string;
  title: string;
  codeName: string;
  role: string;
  kind: NodeKind;
  surfaces: SurfaceTag[];
  showCodeNames: boolean;
  dimmed: boolean;
  isSelected: boolean;
  isBlastTarget: boolean;
  flowStepNumber: number | null;
  isCurrentFlowStep: boolean;
  canDive: boolean;
  badgeText?: string;
  onDive?: (nodeId: string) => void;
}

const SURFACE_LABELS: Record<SurfaceTag, string> = {
  shared: "Shared",
  web: "Web",
  mac: "Mac",
  mcp: "MCP",
  marketing: "Site",
  mobile: "Mobile",
};

function ArchNodeComponent({ data }: NodeProps) {
  const nodeData = data as ArchNodeData;

  return (
    <div
      className="arch-node"
      data-kind={nodeData.kind}
      data-dimmed={nodeData.dimmed ? "true" : "false"}
      data-selected={nodeData.isSelected ? "true" : "false"}
      data-blast={nodeData.isBlastTarget ? "true" : "false"}
      data-flow-active={nodeData.isCurrentFlowStep ? "true" : "false"}
    >
      {/* Hidden invisible handles for React Flow wiring; ELK supplies exact orthogonal endpoints */}
      <Handle type="target" position={Position.Top} style={{ opacity: 0, pointerEvents: "none" }} />
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0, pointerEvents: "none" }} />

      {nodeData.flowStepNumber !== null && (
        <span className="arch-step-circle" title={`Flow step ${nodeData.flowStepNumber}`}>
          {nodeData.flowStepNumber}
        </span>
      )}

      <div>
        <div className="arch-node-header">
          <div className="arch-node-title">{nodeData.title}</div>
        </div>
        {nodeData.showCodeNames ? (
          <div style={{ marginTop: 4 }}>
            <span className="arch-node-code" title={nodeData.codeName}>
              {nodeData.codeName}
            </span>
          </div>
        ) : (
          <div className="arch-node-role" style={{ marginTop: 3 }}>
            {nodeData.role}
          </div>
        )}
      </div>

      {nodeData.kind !== "actor" && (
        <div className="arch-node-footer">
          <div className="arch-node-surfaces">
            {nodeData.surfaces.slice(0, 3).map((surface) => (
              <span key={surface} className="arch-surface-tag">
                {SURFACE_LABELS[surface] ?? surface}
              </span>
            ))}
            {nodeData.badgeText && (
              <span className="arch-surface-tag" style={{ fontFamily: "var(--font-mono)" }}>
                {nodeData.badgeText}
              </span>
            )}
          </div>
          {nodeData.canDive && nodeData.onDive && (
            <button
              type="button"
              className="arch-node-dive-btn"
              onClick={(event) => {
                event.stopPropagation();
                nodeData.onDive?.(nodeData.id);
              }}
              title="Open internal modules"
            >
              <span>Inside</span>
              <ArrowDownRight size={11} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export const ArchNode = memo(ArchNodeComponent);
