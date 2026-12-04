export type NodeKind =
  | "actor"
  | "input"
  | "process"
  | "agent"
  | "store"
  | "output"
  | "gate"
  | "external";

export type EdgeKind = "data" | "control" | "feedback";
export type SurfaceTag = "shared" | "web" | "mac" | "mcp" | "marketing" | "mobile";
export type SurfaceFilter = "all" | "shared" | "web" | "mac" | "mcp";
export type Altitude = 0 | 1 | 2;
export type ThemeMode = "system" | "light" | "dark";

export interface LayerDef {
  id: string;
  order: number;
  title: string;
  explanation: string;
}

export interface CoupledEditRule {
  trigger: string;
  mustAlsoUpdate: string[];
  checks: string[];
}

export interface ContextNode {
  id: string;
  title: string;
  codeName: string;
  role: string;
  layer: string;
  kind: NodeKind;
  surfaces: SurfaceTag[];
  diveToAltitude?: number;
  evidencePaths: string[];
}

export interface ArchEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  codeLabel: string;
  kind: EdgeKind;
  bidirectionalGroup?: string;
  lane?: "outbound" | "inbound";
  evidencePaths?: string[];
}

export interface ArchBlock {
  id: string;
  title: string;
  codeName: string;
  role: string;
  layer: string;
  kind: NodeKind;
  surfaces: SurfaceTag[];
  evidencePaths: string[];
  coupledEdits: CoupledEditRule[];
  tags: string[];
  stats: {
    fileCount: number;
    moduleCount: number;
    interactionCount: number;
  };
}

export interface InternalModuleNode {
  id: string;
  parentBlockId: string;
  title: string;
  codeName: string;
  role: string;
  layer: "ui" | "bridge" | "rules" | "data";
  kind: NodeKind;
  surfaces: SurfaceTag[];
  fileCount: number;
  files: string[];
  interactionIds: string[];
}

export interface BlockInternals {
  blockId: string;
  totalFiles: number;
  nodes: InternalModuleNode[];
  edges: ArchEdge[];
}

export interface IndexedInteraction {
  id: string;
  name: string;
  feature: string;
  intent: string;
  routes: string[];
  journeys: string[];
  triggers: string[];
  risk: string;
  confirmation: string;
  platforms: SurfaceTag[];
  blockIds: string[];
  implementationPaths: string[];
}

export interface FlowStep {
  blockId: string;
  edgeId?: string | null;
  subNodeId?: string | null;
  title: string;
  caption: string;
  codeNote?: string;
  evidencePaths?: string[];
}

export interface UserFlowArea {
  id: string;
  title: string;
  explanation: string;
  primaryBlock: string;
  featureCount: number;
}

export interface UserFlow {
  id: string;
  kind: "feature" | "journey";
  featureId?: string;
  journeyId?: string;
  areaId: string;
  areaTitle: string;
  title: string;
  subtitle: string;
  specRef?: string | null;
  personas?: string[];
  entryPoint?: string;
  surfaces: SurfaceTag[];
  interactionCount: number;
  interactionIds: string[];
  steps: FlowStep[];
}

export interface SystemFlow {
  id: string;
  title: string;
  subtitle: string;
  trigger: string;
  surfaces: SurfaceTag[];
  steps: FlowStep[];
}

export interface ArchitectureMapData {
  schemaVersion: number;
  revision: number;
  generatedBy: string;
  sources: string[];
  product: {
    name: string;
    summary: string;
  };
  metrics: {
    coreResolvers: number;
    coreServices: number;
    serverServices: number;
    supabaseMigrations: number;
    sqliteMigrations: number;
    accountSyncContract: number | null;
    mcpContractVersion: string | null;
    scheduledCrons: number;
    blocks: number;
    edges: number;
    userFeatureFlows: number;
    userJourneys: number;
    indexedInteractions: number;
    systemFlows: number;
  };
  contextLayers: LayerDef[];
  layers: LayerDef[];
  internalLayers: LayerDef[];
  context: {
    nodes: ContextNode[];
    edges: ArchEdge[];
  };
  blocks: ArchBlock[];
  edges: ArchEdge[];
  internals: Record<string, BlockInternals>;
  userFlowAreas: UserFlowArea[];
  interactionsById: Record<string, IndexedInteraction>;
  userFlows: UserFlow[];
  journeys: UserFlow[];
  systemFlows: SystemFlow[];
}

export type ActiveFlow =
  | { category: "user"; flow: UserFlow }
  | { category: "system"; flow: SystemFlow };

export type PinnedItem =
  | { kind: "block"; id: string; title: string; codeName: string }
  | { kind: "module"; id: string; parentBlockId: string; title: string; codeName: string }
  | { kind: "flow"; category: "user" | "system"; id: string; title: string };
