import { memo } from "react";
import type { NodeProps } from "@xyflow/react";

export interface LayerBandNodeData {
  [key: string]: unknown;
  layerId: string;
  title: string;
  explanation: string;
  spotlight: boolean;
  dimmed: boolean;
}

function LayerBandNodeComponent({ data }: NodeProps) {
  const band = data as LayerBandNodeData;

  return (
    <div
      className="arch-layer-band"
      data-spotlight={band.spotlight ? "true" : "false"}
      data-dimmed={band.dimmed ? "true" : "false"}
    >
      <div className="arch-layer-band-label">{band.title}</div>
    </div>
  );
}

export const LayerBandNode = memo(LayerBandNodeComponent);
