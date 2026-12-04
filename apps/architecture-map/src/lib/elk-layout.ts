import ELK, { type ElkExtendedEdge, type ElkNode, type ElkPort } from "elkjs/lib/elk.bundled.js";
import type { ArchEdge, LayerDef } from "../types";

const elk = new ELK();

export interface LayoutNodeInput {
  id: string;
  layer: string;
  width?: number;
  height?: number;
}

export interface ComputedPoint {
  x: number;
  y: number;
}

export interface ComputedEdgeLayout {
  id: string;
  points: ComputedPoint[];
  svgPath: string;
  labelX: number;
  labelY: number;
}

export interface ComputedLayerBand {
  layerId: string;
  title: string;
  explanation: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputedGraphLayout {
  nodes: Record<string, { x: number; y: number; width: number; height: number }>;
  edges: Record<string, ComputedEdgeLayout>;
  bands: ComputedLayerBand[];
}

const DEFAULT_NODE_WIDTH = 252;
const DEFAULT_NODE_HEIGHT = 104;

function buildRoundedOrthogonalPath(points: ComputedPoint[], radius = 7): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;

    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }

  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectsOverlap(a: Rect, b: Rect, pad = 6): boolean {
  return (
    a.x - pad < b.x + b.width &&
    a.x + a.width + pad > b.x &&
    a.y - pad < b.y + b.height &&
    a.y + a.height + pad > b.y
  );
}

function estimateLabelBox(cx: number, cy: number, text: string): Rect {
  const width = Math.min(212, Math.max(76, text.length * 6.4 + 18));
  const height = 24;
  return {
    x: cx - width / 2,
    y: cy - height / 2,
    width,
    height,
  };
}

function resolveCollisionFreeLabelPosition(
  points: ComputedPoint[],
  edge: ArchEdge,
  nodeRects: Rect[],
  placedLabels: Rect[],
): { x: number; y: number } {
  if (points.length < 2) {
    return { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0 };
  }

  const labelText = edge.label || edge.codeLabel || "";
  const segments: { a: ComputedPoint; b: ComputedPoint; len: number; index: number }[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len >= 12) segments.push({ a, b, len, index: i });
  }
  if (segments.length === 0) {
    return { x: points[0].x, y: points[0].y };
  }

  // Prefer longest interior segments first
  segments.sort((s1, s2) => {
    const w1 = points.length > 3 && (s1.index === 0 || s1.index === points.length - 2) ? s1.len * 0.72 : s1.len;
    const w2 = points.length > 3 && (s2.index === 0 || s2.index === points.length - 2) ? s2.len * 0.72 : s2.len;
    return w2 - w1;
  });

  const preferredT = edge.bidirectionalGroup
    ? edge.lane === "outbound"
      ? [0.35, 0.25, 0.5, 0.65, 0.2, 0.78]
      : [0.65, 0.75, 0.5, 0.35, 0.8, 0.22]
    : [0.5, 0.38, 0.62, 0.26, 0.74];

  const perpOffsets = edge.bidirectionalGroup
    ? edge.lane === "outbound"
      ? [-14, 0, -28, 14, -42, 28]
      : [14, 0, 28, -14, 42, -28]
    : [0, -16, 16, -30, 30];

  let bestPos = {
    x: (segments[0].a.x + segments[0].b.x) / 2,
    y: (segments[0].a.y + segments[0].b.y) / 2,
  };
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (const seg of segments) {
    const isVertical = Math.abs(seg.b.y - seg.a.y) >= Math.abs(seg.b.x - seg.a.x);
    for (const t of preferredT) {
      const baseX = seg.a.x + (seg.b.x - seg.a.x) * t;
      const baseY = seg.a.y + (seg.b.y - seg.a.y) * t;
      for (const offset of perpOffsets) {
        const cx = isVertical ? baseX + offset : baseX;
        const cy = isVertical ? baseY : baseY + offset;
        const box = estimateLabelBox(cx, cy, labelText);

        let penalty = Math.abs(offset) * 0.05;
        for (const labelRect of placedLabels) {
          if (rectsOverlap(box, labelRect, 6)) penalty += 100;
        }
        for (const nodeRect of nodeRects) {
          if (rectsOverlap(box, nodeRect, 4)) penalty += 200;
        }

        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          bestPos = { x: cx, y: cy };
          if (penalty < 1) {
            placedLabels.push(box);
            return bestPos;
          }
        }
      }
    }
  }

  placedLabels.push(estimateLabelBox(bestPos.x, bestPos.y, labelText));
  return bestPos;
}

export async function computeElkLayeredLayout(
  nodes: LayoutNodeInput[],
  edges: ArchEdge[],
  layers: LayerDef[],
): Promise<ComputedGraphLayout> {
  const layerOrder = new Map(layers.map((layer) => [layer.id, layer.order]));
  const nodeLayerOrder = new Map(nodes.map((node) => [node.id, layerOrder.get(node.layer) ?? 0]));

  // Allocate explicit separated ports per node/side so bidirectional lanes and multi-edge
  // fan-out attach to distinct non-overlapping tracks.
  const portsByNode = new Map<string, ElkPort[]>();
  for (const node of nodes) portsByNode.set(node.id, []);

  const edgePorts = new Map<string, { sourcePort: string; targetPort: string }>();

  // Sort edges deterministically so port order stays clean and stable across renders.
  const sortedEdges = [...edges].sort((a, b) => a.id.localeCompare(b.id));

  for (const edge of sortedEdges) {
    const srcOrder = nodeLayerOrder.get(edge.source) ?? 0;
    const tgtOrder = nodeLayerOrder.get(edge.target) ?? 0;

    let srcSide: "NORTH" | "SOUTH" | "EAST" | "WEST" = "SOUTH";
    let tgtSide: "NORTH" | "SOUTH" | "EAST" | "WEST" = "NORTH";

    if (tgtOrder > srcOrder) {
      srcSide = "SOUTH";
      tgtSide = "NORTH";
    } else if (tgtOrder < srcOrder) {
      srcSide = "NORTH";
      tgtSide = "SOUTH";
    } else {
      srcSide = edge.lane === "inbound" ? "WEST" : "EAST";
      tgtSide = edge.lane === "inbound" ? "EAST" : "WEST";
    }

    const sourcePortId = `${edge.source}__out__${edge.id}`;
    const targetPortId = `${edge.target}__in__${edge.id}`;

    portsByNode.get(edge.source)?.push({
      id: sourcePortId,
      width: 6,
      height: 6,
      layoutOptions: {
        "elk.port.side": srcSide,
      },
    });
    portsByNode.get(edge.target)?.push({
      id: targetPortId,
      width: 6,
      height: 6,
      layoutOptions: {
        "elk.port.side": tgtSide,
      },
    });

    edgePorts.set(edge.id, { sourcePort: sourcePortId, targetPort: targetPortId });
  }

  const elkChildren: ElkNode[] = nodes.map((node) => {
    const width = node.width ?? DEFAULT_NODE_WIDTH;
    const height = node.height ?? DEFAULT_NODE_HEIGHT;
    const partition = layerOrder.get(node.layer) ?? 0;
    return {
      id: node.id,
      width,
      height,
      ports: portsByNode.get(node.id) ?? [],
      layoutOptions: {
        "elk.partitioning.partition": String(partition),
        "elk.portConstraints": "FIXED_SIDE",
        "elk.spacing.portPort": "18",
      },
    };
  });

  const elkEdges: ElkExtendedEdge[] = sortedEdges.map((edge) => {
    const ports = edgePorts.get(edge.id)!;
    return {
      id: edge.id,
      sources: [ports.sourcePort],
      targets: [ports.targetPort],
    };
  });

  const graph: ElkNode = {
    id: "cadence-arch-root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.partitioning.activate": "true",
      "elk.layered.spacing.nodeNodeBetweenLayers": "152",
      "elk.spacing.nodeNode": "76",
      "elk.spacing.edgeEdge": "34",
      "elk.spacing.edgeNode": "44",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "32",
      "elk.layered.spacing.edgeNodeBetweenLayers": "42",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.mergeEdges": "false",
      "elk.padding": "[top=48,left=48,bottom=48,right=48]",
    },
    children: elkChildren,
    edges: elkEdges,
  };

  const laidOut = await elk.layout(graph);

  const nodePositions: Record<string, { x: number; y: number; width: number; height: number }> = {};
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;

  for (const child of laidOut.children ?? []) {
    const x = child.x ?? 0;
    const y = child.y ?? 0;
    const width = child.width ?? DEFAULT_NODE_WIDTH;
    const height = child.height ?? DEFAULT_NODE_HEIGHT;
    nodePositions[child.id] = { x, y, width, height };
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + width);
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 800;
  }

  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const nodeRects: Rect[] = Object.values(nodePositions);
  const placedLabels: Rect[] = [];
  const computedEdges: Record<string, ComputedEdgeLayout> = {};

  for (const elkEdge of laidOut.edges ?? []) {
    const rawEdge = edgeById.get(elkEdge.id);
    if (!rawEdge) continue;

    const points: ComputedPoint[] = [];
    for (const section of elkEdge.sections ?? []) {
      points.push({ x: section.startPoint.x, y: section.startPoint.y });
      for (const bp of section.bendPoints ?? []) {
        points.push({ x: bp.x, y: bp.y });
      }
      points.push({ x: section.endPoint.x, y: section.endPoint.y });
    }

    const labelPos = resolveCollisionFreeLabelPosition(points, rawEdge, nodeRects, placedLabels);
    computedEdges[elkEdge.id] = {
      id: elkEdge.id,
      points,
      svgPath: buildRoundedOrthogonalPath(points, 7),
      labelX: labelPos.x,
      labelY: labelPos.y,
    };
  }

  // Compute aligned horizontal Layer Bands from actual ELK node bounds per layer.
  const bands: ComputedLayerBand[] = [];
  const bandPadX = 36;
  const bandPadTop = 34;
  const bandPadBottom = 20;

  for (const layer of [...layers].sort((a, b) => a.order - b.order)) {
    const layerNodes = nodes
      .filter((n) => n.layer === layer.id)
      .map((n) => nodePositions[n.id])
      .filter(Boolean);
    if (layerNodes.length === 0) continue;

    const top = Math.min(...layerNodes.map((n) => n.y));
    const bottom = Math.max(...layerNodes.map((n) => n.y + n.height));
    bands.push({
      layerId: layer.id,
      title: layer.title,
      explanation: layer.explanation,
      x: minX - bandPadX,
      y: top - bandPadTop,
      width: maxX - minX + bandPadX * 2,
      height: bottom - top + bandPadTop + bandPadBottom,
    });
  }

  return {
    nodes: nodePositions,
    edges: computedEdges,
    bands,
  };
}
