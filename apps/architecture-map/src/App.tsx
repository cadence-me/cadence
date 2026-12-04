import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowDownRight, ArrowUpLeft, Maximize2, Minus, Plus } from "lucide-react";
import rawData from "@arch-data";
import { ArchNode, type ArchNodeData } from "./components/ArchNode";
import { FlowPlaybackBar } from "./components/FlowPlaybackBar";
import { FlowsDrawer } from "./components/FlowsDrawer";
import { InspectorDrawer, type SelectedEntity } from "./components/InspectorDrawer";
import { LayerBandNode, type LayerBandNodeData } from "./components/LayerBandNode";
import { LayersSidebar } from "./components/LayersSidebar";
import { OpenChevronMarkers, OrthogonalElkEdge, type OrthogonalElkEdgeData } from "./components/OrthogonalElkEdge";
import { PinboardDrawer } from "./components/PinboardDrawer";
import { SearchModal, type SearchJumpTarget } from "./components/SearchModal";
import { TopBar } from "./components/TopBar";
import { computeElkLayeredLayout, type ComputedGraphLayout, type LayoutNodeInput } from "./lib/elk-layout";
import type {
  ActiveFlow,
  Altitude,
  ArchEdge,
  ArchitectureMapData,
  LayerDef,
  PinnedItem,
  SurfaceFilter,
  SurfaceTag,
  SystemFlow,
  ThemeMode,
  UserFlow,
} from "./types";

const data = rawData as ArchitectureMapData;

const nodeTypes = {
  archNode: ArchNode,
  layerBand: LayerBandNode,
};

const edgeTypes = {
  orthogonalElk: OrthogonalElkEdge,
};

function matchesSurface(surfaces: SurfaceTag[], filter: SurfaceFilter): boolean {
  if (filter === "all") return true;
  if (filter === "shared") return surfaces.includes("shared");
  return surfaces.includes(filter) || surfaces.includes("shared");
}

function ArchitectureExplorerInner() {
  const reactFlow = useReactFlow();

  const [altitude, setAltitude] = useState<Altitude>(1);
  const [zoomedBlockId, setZoomedBlockId] = useState<string | null>(null);
  const [spotlightLayerId, setSpotlightLayerId] = useState<string | null>(null);
  const [surfaceFilter, setSurfaceFilter] = useState<SurfaceFilter>("all");
  const [showCodeNames, setShowCodeNames] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1080 : true,
  );
  const [activeDrawer, setActiveDrawer] = useState<"inspector" | "flows" | "pinboard" | null>(null);
  const [selection, setSelection] = useState<SelectedEntity | null>(null);
  const [blastRadiusActive, setBlastRadiusActive] = useState(false);
  const [activeFlow, setActiveFlow] = useState<ActiveFlow | null>(null);
  const [flowStepIndex, setFlowStepIndex] = useState(0);
  const [isPlayingFlow, setIsPlayingFlow] = useState(false);
  const [pinnedItems, setPinnedItems] = useState<PinnedItem[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [currentZoom, setCurrentZoom] = useState(1);
  const [userZoomed, setUserZoomed] = useState(false);
  const [layout, setLayout] = useState<ComputedGraphLayout | null>(null);

  const layoutRunRef = useRef(0);

  // Sync light/dark theme with system preference or manual override.
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = themeMode === "system" ? (media.matches ? "dark" : "light") : themeMode;
      document.documentElement.setAttribute("data-theme", resolved);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [themeMode]);

  const blockById = useMemo(() => new Map(data.blocks.map((b) => [b.id, b])), []);
  const contextNodeById = useMemo(() => new Map(data.context.nodes.map((n) => [n.id, n])), []);

  const zoomedBlock = zoomedBlockId ? blockById.get(zoomedBlockId) ?? null : null;

  const activeLayers: LayerDef[] = useMemo(() => {
    if (altitude === 0) return data.contextLayers;
    if (altitude === 2) return data.internalLayers;
    return data.layers;
  }, [altitude]);

  const activeRawEdges: ArchEdge[] = useMemo(() => {
    if (altitude === 0) return data.context.edges;
    if (altitude === 2 && zoomedBlockId) return data.internals[zoomedBlockId]?.edges ?? [];
    return data.edges;
  }, [altitude, zoomedBlockId]);

  const activeLayoutNodes: LayoutNodeInput[] = useMemo(() => {
    if (altitude === 0) {
      return data.context.nodes.map((n) => ({
        id: n.id,
        layer: n.layer,
        width: n.kind === "actor" ? 240 : n.id === "cadence-system" ? 286 : 258,
        height: n.kind === "actor" ? 80 : 112,
      }));
    }
    if (altitude === 2 && zoomedBlockId) {
      const internal = data.internals[zoomedBlockId];
      return (internal?.nodes ?? []).map((mod) => ({
        id: mod.id,
        layer: mod.layer,
        width: 272,
        height: 118,
      }));
    }
    return data.blocks.map((block) => ({
      id: block.id,
      layer: block.layer,
      width: 268,
      height: 118,
    }));
  }, [altitude, zoomedBlockId]);

  const countsByLayer = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const layer of activeLayers) counts[layer.id] = 0;
    for (const node of activeLayoutNodes) {
      counts[node.layer] = (counts[node.layer] ?? 0) + 1;
    }
    return counts;
  }, [activeLayers, activeLayoutNodes]);

  // Run ELK layered orthogonal layout whenever altitude or zoomed block changes.
  useEffect(() => {
    const runId = ++layoutRunRef.current;
    computeElkLayeredLayout(activeLayoutNodes, activeRawEdges, activeLayers).then((computed) => {
      if (runId !== layoutRunRef.current) return;
      setLayout(computed);
      setUserZoomed(false);
      requestAnimationFrame(() => {
        reactFlow.fitView({ padding: 0.14, duration: 240 });
      });
    });
  }, [activeLayoutNodes, activeRawEdges, activeLayers, reactFlow]);

  // Auto-advance timer when flow playback is playing.
  useEffect(() => {
    if (!isPlayingFlow || !activeFlow) return;
    const total = activeFlow.flow.steps.length;
    const timer = window.setInterval(() => {
      setFlowStepIndex((prev) => {
        if (prev >= total - 1) {
          setIsPlayingFlow(false);
          return prev;
        }
        return prev + 1;
      });
    }, 2400);
    return () => window.clearInterval(timer);
  }, [isPlayingFlow, activeFlow]);

  const handleSetAltitude = useCallback((nextAlt: Altitude) => {
    setAltitude(nextAlt);
    if (nextAlt !== 2) setZoomedBlockId(null);
    setSpotlightLayerId(null);
    setBlastRadiusActive(false);
    setSelection(null);
  }, []);

  const handleDiveBlock = useCallback(
    (blockId: string, focusModuleId?: string | null) => {
      if (!data.internals[blockId]) return;
      setZoomedBlockId(blockId);
      setAltitude(2);
      setSpotlightLayerId(null);
      setBlastRadiusActive(false);
      if (focusModuleId) {
        const mod = data.internals[blockId].nodes.find((n) => n.id === focusModuleId);
        const parent = blockById.get(blockId);
        if (mod && parent) {
          setSelection({ kind: "module", module: mod, parentBlock: parent });
          setActiveDrawer("inspector");
          return;
        }
      }
      setSelection(null);
    },
    [blockById],
  );

  const handleStepLayer = useCallback(
    (delta: -1 | 1) => {
      const sorted = [...activeLayers].sort((a, b) => a.order - b.order);
      if (sorted.length === 0) return;
      if (!spotlightLayerId) {
        setSpotlightLayerId(delta > 0 ? sorted[0].id : sorted[sorted.length - 1].id);
        return;
      }
      const idx = sorted.findIndex((l) => l.id === spotlightLayerId);
      const next = (idx + delta + sorted.length) % sorted.length;
      setSpotlightLayerId(sorted[next].id);
    },
    [activeLayers, spotlightLayerId],
  );

  // Global keyboard shortcuts: Cmd/Ctrl+K or '/' search, Escape zoom-out/close, arrows for flow/layers.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }

      if (inInput) return;

      if (event.key === "/") {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }

      if (event.key === "Escape") {
        if (searchOpen) {
          setSearchOpen(false);
        } else if (altitude === 2) {
          handleSetAltitude(1);
        } else if (activeFlow) {
          setActiveFlow(null);
          setIsPlayingFlow(false);
        } else if (spotlightLayerId) {
          setSpotlightLayerId(null);
        } else if (blastRadiusActive) {
          setBlastRadiusActive(false);
        } else if (activeDrawer) {
          setActiveDrawer(null);
        }
        return;
      }

      if (activeFlow) {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setFlowStepIndex((idx) => Math.min(idx + 1, activeFlow.flow.steps.length - 1));
          return;
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setFlowStepIndex((idx) => Math.max(idx - 1, 0));
          return;
        }
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        handleStepLayer(-1);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        handleStepLayer(1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, altitude, activeFlow, spotlightLayerId, blastRadiusActive, activeDrawer, handleSetAltitude, handleStepLayer]);

  // Compute Blast Radius highlighted node IDs when active on a selected Altitude-1 block.
  const blastRadiusIds = useMemo(() => {
    if (!blastRadiusActive || altitude !== 1 || selection?.kind !== "block") {
      return null;
    }
    const ids = new Set<string>([selection.block.id]);
    for (const edge of data.edges) {
      if (edge.source === selection.block.id) ids.add(edge.target);
      if (edge.target === selection.block.id) ids.add(edge.source);
    }
    return ids;
  }, [blastRadiusActive, altitude, selection]);

  // Flow highlight sets
  const flowBlockSet = useMemo(() => {
    if (!activeFlow || altitude !== 1) return null;
    return new Set(activeFlow.flow.steps.map((s) => s.blockId));
  }, [activeFlow, altitude]);

  const flowEdgeSet = useMemo(() => {
    if (!activeFlow || altitude !== 1) return null;
    return new Set(activeFlow.flow.steps.map((s) => s.edgeId).filter((id): id is string => Boolean(id)));
  }, [activeFlow, altitude]);

  const activeFlowStep = activeFlow ? activeFlow.flow.steps[flowStepIndex] ?? null : null;

  const handleSelectEdge = useCallback(
    (edgeId: string) => {
      const edge = activeRawEdges.find((e) => e.id === edgeId);
      if (!edge) return;
      setSelection({ kind: "edge", edge });
      setActiveDrawer("inspector");
    },
    [activeRawEdges],
  );

  // Build React Flow nodes (Layer Bands + Architecture Cards)
  const rfNodes: Node[] = useMemo(() => {
    if (!layout) return [];
    const results: Node[] = [];

    for (const band of layout.bands) {
      const isSpotlight = spotlightLayerId === band.layerId;
      const isDimmed = Boolean(spotlightLayerId && spotlightLayerId !== band.layerId);
      const bandData: LayerBandNodeData = {
        layerId: band.layerId,
        title: band.title,
        explanation: band.explanation,
        spotlight: isSpotlight,
        dimmed: isDimmed,
      };
      results.push({
        id: `__band__${band.layerId}`,
        type: "layerBand",
        position: { x: band.x, y: band.y },
        data: bandData,
        style: { width: band.width, height: band.height, zIndex: -10 },
        draggable: false,
        selectable: false,
        focusable: false,
      });
    }

    const selectedNodeId =
      selection?.kind === "block"
        ? selection.block.id
        : selection?.kind === "module"
          ? selection.module.id
          : selection?.kind === "context-node"
            ? selection.node.id
            : null;

    const pushNode = (
      id: string,
      title: string,
      codeName: string,
      role: string,
      layer: string,
      kind: ArchNodeData["kind"],
      surfaces: SurfaceTag[],
      canDive: boolean,
      badgeText?: string,
    ) => {
      const pos = layout.nodes[id];
      if (!pos) return;

      const surfaceMiss = !matchesSurface(surfaces, surfaceFilter);
      const layerDim = Boolean(spotlightLayerId && spotlightLayerId !== layer);
      const blastDim = Boolean(blastRadiusIds && !blastRadiusIds.has(id));
      const flowDim = Boolean(flowBlockSet && !flowBlockSet.has(id));

      let flowStepNumber: number | null = null;
      if (activeFlow && altitude === 1) {
        const idx = activeFlow.flow.steps.findIndex((s) => s.blockId === id);
        if (idx >= 0) flowStepNumber = idx + 1;
      }

      const nodeData: ArchNodeData = {
        id,
        title,
        codeName,
        role,
        kind,
        surfaces,
        showCodeNames,
        dimmed: surfaceMiss || layerDim || blastDim || flowDim,
        isSelected: selectedNodeId === id,
        isBlastTarget: Boolean(blastRadiusIds && blastRadiusIds.has(id) && id !== selectedNodeId),
        flowStepNumber,
        isCurrentFlowStep: Boolean(activeFlowStep && activeFlowStep.blockId === id && altitude === 1),
        canDive,
        badgeText,
        onDive: (nodeId) => {
          if (altitude === 0 && nodeId === "cadence-system") {
            handleSetAltitude(1);
          } else if (altitude === 1) {
            handleDiveBlock(nodeId);
          }
        },
      };

      results.push({
        id,
        type: "archNode",
        position: { x: pos.x, y: pos.y },
        data: nodeData,
        style: { width: pos.width, height: pos.height },
        draggable: false,
      });
    };

    if (altitude === 0) {
      for (const node of data.context.nodes) {
        pushNode(
          node.id,
          node.title,
          node.codeName,
          node.role,
          node.layer,
          node.kind,
          node.surfaces,
          node.diveToAltitude === 1,
        );
      }
    } else if (altitude === 2 && zoomedBlockId) {
      const internal = data.internals[zoomedBlockId];
      for (const mod of internal?.nodes ?? []) {
        pushNode(
          mod.id,
          mod.title,
          mod.codeName,
          mod.role,
          mod.layer,
          mod.kind,
          mod.surfaces,
          false,
          `${mod.fileCount} ${mod.fileCount === 1 ? "file" : "files"}`,
        );
      }
    } else {
      for (const block of data.blocks) {
        pushNode(
          block.id,
          block.title,
          block.codeName,
          block.role,
          block.layer,
          block.kind,
          block.surfaces,
          true,
          `${block.stats.moduleCount} mod`,
        );
      }
    }

    return results;
  }, [
    layout,
    altitude,
    zoomedBlockId,
    spotlightLayerId,
    surfaceFilter,
    showCodeNames,
    selection,
    blastRadiusIds,
    flowBlockSet,
    activeFlow,
    activeFlowStep,
    handleSetAltitude,
    handleDiveBlock,
  ]);

  // Build React Flow orthogonal ELK edges
  const rfEdges: Edge[] = useMemo(() => {
    if (!layout) return [];
    const nodeLayerById = new Map(activeLayoutNodes.map((n) => [n.id, n.layer]));
    const selectedEdgeId = selection?.kind === "edge" ? selection.edge.id : null;

    return activeRawEdges.map((edge) => {
      const computed = layout.edges[edge.id];
      const srcLayer = nodeLayerById.get(edge.source);
      const tgtLayer = nodeLayerById.get(edge.target);

      // Keep cross-layer edges connected to a spotlighted layer readable!
      const touchesSpotlight =
        !spotlightLayerId || srcLayer === spotlightLayerId || tgtLayer === spotlightLayerId;
      const touchesBlast =
        !blastRadiusIds || (blastRadiusIds.has(edge.source) && blastRadiusIds.has(edge.target));
      const inFlow = !flowEdgeSet || flowEdgeSet.has(edge.id);

      const isCurrentStepEdge = Boolean(activeFlowStep?.edgeId && activeFlowStep.edgeId === edge.id);
      const isHighlighted =
        isCurrentStepEdge ||
        Boolean(flowEdgeSet && flowEdgeSet.has(edge.id)) ||
        Boolean(blastRadiusIds && touchesBlast && selection?.kind === "block" && (edge.source === selection.block.id || edge.target === selection.block.id));

      const edgeData: OrthogonalElkEdgeData = {
        svgPath: computed?.svgPath ?? "",
        labelX: computed?.labelX ?? 0,
        labelY: computed?.labelY ?? 0,
        label: edge.label,
        codeLabel: edge.codeLabel,
        kind: edge.kind,
        showCodeNames,
        dimmed: !touchesSpotlight || !touchesBlast || !inFlow,
        highlighted: isHighlighted,
        isSelected: selectedEdgeId === edge.id,
        lane: edge.lane,
        onSelectEdge: handleSelectEdge,
      };

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "orthogonalElk",
        data: edgeData,
      };
    });
  }, [
    layout,
    activeLayoutNodes,
    activeRawEdges,
    spotlightLayerId,
    blastRadiusIds,
    flowEdgeSet,
    activeFlowStep,
    selection,
    showCodeNames,
    handleSelectEdge,
  ]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      if (node.id.startsWith("__band__")) return;
      if (altitude === 0) {
        const ctxNode = contextNodeById.get(node.id);
        if (ctxNode) {
          setSelection({ kind: "context-node", node: ctxNode });
          setActiveDrawer("inspector");
        }
      } else if (altitude === 1) {
        const block = blockById.get(node.id);
        if (block) {
          setSelection({ kind: "block", block });
          setActiveDrawer("inspector");
        }
      } else if (altitude === 2 && zoomedBlockId) {
        const mod = data.internals[zoomedBlockId]?.nodes.find((n) => n.id === node.id);
        const parent = blockById.get(zoomedBlockId);
        if (mod && parent) {
          setSelection({ kind: "module", module: mod, parentBlock: parent });
          setActiveDrawer("inspector");
        }
      }
    },
    [altitude, zoomedBlockId, blockById, contextNodeById],
  );

  const handleNodeDoubleClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      if (node.id.startsWith("__band__")) return;
      if (altitude === 0 && node.id === "cadence-system") {
        handleSetAltitude(1);
      } else if (altitude === 1) {
        handleDiveBlock(node.id);
      }
    },
    [altitude, handleSetAltitude, handleDiveBlock],
  );

  const handleTogglePinCurrent = useCallback(() => {
    if (!selection) return;
    if (selection.kind === "block") {
      const id = selection.block.id;
      setPinnedItems((prev) =>
        prev.some((p) => p.kind === "block" && p.id === id)
          ? prev.filter((p) => !(p.kind === "block" && p.id === id))
          : [...prev, { kind: "block", id, title: selection.block.title, codeName: selection.block.codeName }],
      );
    } else if (selection.kind === "module") {
      const id = selection.module.id;
      setPinnedItems((prev) =>
        prev.some((p) => p.kind === "module" && p.id === id)
          ? prev.filter((p) => !(p.kind === "module" && p.id === id))
          : [
              ...prev,
              {
                kind: "module",
                id,
                parentBlockId: selection.parentBlock.id,
                title: selection.module.title,
                codeName: selection.module.codeName,
              },
            ],
      );
    }
  }, [selection]);

  const handleTogglePinFlow = useCallback((category: "user" | "system", id: string, title: string) => {
    setPinnedItems((prev) =>
      prev.some((p) => p.kind === "flow" && p.id === id)
        ? prev.filter((p) => !(p.kind === "flow" && p.id === id))
        : [...prev, { kind: "flow", category, id, title }],
    );
  }, []);

  const isSelectionPinned = useMemo(() => {
    if (!selection) return false;
    if (selection.kind === "block") {
      return pinnedItems.some((p) => p.kind === "block" && p.id === selection.block.id);
    }
    if (selection.kind === "module") {
      return pinnedItems.some((p) => p.kind === "module" && p.id === selection.module.id);
    }
    return false;
  }, [selection, pinnedItems]);

  const startUserFlow = useCallback((flow: UserFlow) => {
    setAltitude(1);
    setZoomedBlockId(null);
    setSpotlightLayerId(null);
    setBlastRadiusActive(false);
    setActiveFlow({ category: "user", flow });
    setFlowStepIndex(0);
    setIsPlayingFlow(false);
  }, []);

  const startSystemFlow = useCallback((flow: SystemFlow) => {
    setAltitude(1);
    setZoomedBlockId(null);
    setSpotlightLayerId(null);
    setBlastRadiusActive(false);
    setActiveFlow({ category: "system", flow });
    setFlowStepIndex(0);
    setIsPlayingFlow(false);
  }, []);

  const handleSearchSelect = useCallback(
    (target: SearchJumpTarget) => {
      setSearchOpen(false);
      if (target.type === "block") {
        setAltitude(1);
        setZoomedBlockId(null);
        setActiveFlow(null);
        const block = blockById.get(target.blockId);
        if (block) {
          setSelection({ kind: "block", block });
          setActiveDrawer("inspector");
        }
      } else if (target.type === "module") {
        setActiveFlow(null);
        handleDiveBlock(target.blockId, target.moduleId);
      } else if (target.type === "user-flow") {
        startUserFlow(target.flow);
        setActiveDrawer("flows");
      } else if (target.type === "system-flow") {
        startSystemFlow(target.flow);
        setActiveDrawer("flows");
      }
    },
    [blockById, handleDiveBlock, startUserFlow, startSystemFlow],
  );

  const handleMoveEnd = useCallback((evt: unknown, viewport: Viewport) => {
    setCurrentZoom(viewport.zoom);
    if (evt) setUserZoomed(true);
  }, []);

  // Gentle semantic zoom transition affordances (only after manual zoom interaction)
  const zoomHint = useMemo(() => {
    if (!userZoomed) return null;
    if (altitude === 1 && currentZoom >= 1.55 && selection?.kind === "block") {
      return {
        label: `Zoomed in on ${selection.block.title}`,
        actionLabel: "Dive into internals",
        direction: "in" as const,
        onAction: () => handleDiveBlock(selection.block.id),
      };
    }
    if (altitude === 1 && currentZoom <= 0.32) {
      return {
        label: "Zoomed far out",
        actionLabel: "View Context (Altitude 0)",
        direction: "out" as const,
        onAction: () => handleSetAltitude(0),
      };
    }
    if (altitude === 2 && currentZoom <= 0.32) {
      return {
        label: "Zoomed far out",
        actionLabel: "Back to System map",
        direction: "out" as const,
        onAction: () => handleSetAltitude(1),
      };
    }
    return null;
  }, [userZoomed, altitude, currentZoom, selection, handleDiveBlock, handleSetAltitude]);

  const totalFlowsCount = data.userFlows.length + data.systemFlows.length;

  return (
    <div className="arch-shell">
      <TopBar
        altitude={altitude}
        zoomedBlockTitle={zoomedBlock?.title ?? null}
        surfaceFilter={surfaceFilter}
        showCodeNames={showCodeNames}
        sidebarOpen={sidebarOpen}
        activeDrawer={activeDrawer}
        pinnedCount={pinnedItems.length}
        totalFlowsCount={totalFlowsCount}
        themeMode={themeMode}
        onSetAltitude={handleSetAltitude}
        onSurfaceChange={setSurfaceFilter}
        onToggleCodeNames={() => setShowCodeNames((prev) => !prev)}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        onOpenSearch={() => setSearchOpen(true)}
        onToggleDrawer={(drawer) =>
          setActiveDrawer((curr) => (curr === drawer ? null : drawer))
        }
        onCycleTheme={() =>
          setThemeMode((prev) =>
            prev === "system" ? "light" : prev === "light" ? "dark" : "system",
          )
        }
      />

      <div className="arch-workspace">
        {sidebarOpen && (
          <LayersSidebar
            altitude={altitude}
            layers={activeLayers}
            countsByLayer={countsByLayer}
            spotlightLayerId={spotlightLayerId}
            onSelectLayer={setSpotlightLayerId}
            onStepLayer={handleStepLayer}
          />
        )}

        <main className="arch-canvas-wrap" aria-label="Interactive architecture diagram">
          <OpenChevronMarkers />

          {zoomHint && (
            <div className="arch-zoom-hint">
              <span>{zoomHint.label}</span>
              <button
                type="button"
                className="arch-btn"
                data-active="true"
                onClick={zoomHint.onAction}
              >
                {zoomHint.direction === "in" ? <ArrowDownRight size={12} /> : <ArrowUpLeft size={12} />}
                <span>{zoomHint.actionLabel}</span>
              </button>
            </div>
          )}

          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={handleNodeClick}
            onNodeDoubleClick={handleNodeDoubleClick}
            onPaneClick={() => {
              setSelection(null);
              setBlastRadiusActive(false);
              if (activeDrawer === "inspector") setActiveDrawer(null);
            }}
            onMoveEnd={handleMoveEnd}
            minZoom={0.28}
            maxZoom={2.1}
            fitView
            fitViewOptions={{ padding: 0.14 }}
            proOptions={{ hideAttribution: true }}
            nodesConnectable={false}
            elementsSelectable
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1}
              color="var(--line)"
            />
          </ReactFlow>

          {/* Bottom-left calm zoom controls */}
          <div className="arch-canvas-controls">
            <button
              type="button"
              className="arch-btn arch-btn-icon"
              onClick={() => reactFlow.zoomIn({ duration: 160 })}
              title="Zoom in"
              aria-label="Zoom in"
            >
              <Plus size={13} />
            </button>
            <button
              type="button"
              className="arch-btn arch-btn-icon"
              onClick={() => reactFlow.zoomOut({ duration: 160 })}
              title="Zoom out"
              aria-label="Zoom out"
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              className="arch-btn"
              onClick={() => reactFlow.fitView({ padding: 0.14, duration: 220 })}
              title="Fit diagram to viewport"
            >
              <Maximize2 size={12} />
              <span>Fit view</span>
            </button>
            {altitude === 2 && (
              <button
                type="button"
                className="arch-btn"
                onClick={() => handleSetAltitude(1)}
              >
                <ArrowUpLeft size={12} />
                <span>Back to system map</span>
              </button>
            )}
          </div>

          {activeFlow && altitude === 1 && (
            <FlowPlaybackBar
              activeFlow={activeFlow}
              stepIndex={flowStepIndex}
              isPlaying={isPlayingFlow}
              onPrev={() => setFlowStepIndex((idx) => Math.max(0, idx - 1))}
              onNext={() =>
                setFlowStepIndex((idx) => Math.min(activeFlow.flow.steps.length - 1, idx + 1))
              }
              onTogglePlay={() => setIsPlayingFlow((prev) => !prev)}
              onZoomIntoStep={() => {
                if (activeFlowStep) {
                  setIsPlayingFlow(false);
                  handleDiveBlock(activeFlowStep.blockId, activeFlowStep.subNodeId);
                }
              }}
              onClose={() => {
                setActiveFlow(null);
                setIsPlayingFlow(false);
              }}
            />
          )}
        </main>

        {activeDrawer === "inspector" && selection && (
          <InspectorDrawer
            data={data}
            selection={selection}
            isPinned={isSelectionPinned}
            blastRadiusActive={blastRadiusActive}
            onClose={() => setActiveDrawer(null)}
            onDiveBlock={(blockId) => handleDiveBlock(blockId)}
            onDiveContext={() => handleSetAltitude(1)}
            onTogglePin={handleTogglePinCurrent}
            onToggleBlastRadius={() => setBlastRadiusActive((prev) => !prev)}
            onPlayUserFlow={startUserFlow}
          />
        )}

        {activeDrawer === "flows" && (
          <FlowsDrawer
            data={data}
            activeFlow={activeFlow}
            pinnedItems={pinnedItems}
            onClose={() => setActiveDrawer(null)}
            onSelectUserFlow={startUserFlow}
            onSelectSystemFlow={startSystemFlow}
            onTogglePinFlow={handleTogglePinFlow}
          />
        )}

        {activeDrawer === "pinboard" && (
          <PinboardDrawer
            data={data}
            pinnedItems={pinnedItems}
            onClose={() => setActiveDrawer(null)}
            onRemoveItem={(item) =>
              setPinnedItems((prev) =>
                prev.filter((p) => !(p.kind === item.kind && p.id === item.id)),
              )
            }
            onClearAll={() => setPinnedItems([])}
          />
        )}
      </div>

      {searchOpen && (
        <SearchModal
          data={data}
          onClose={() => setSearchOpen(false)}
          onSelect={handleSearchSelect}
        />
      )}
    </div>
  );
}

export function App() {
  return (
    <ReactFlowProvider>
      <ArchitectureExplorerInner />
    </ReactFlowProvider>
  );
}
