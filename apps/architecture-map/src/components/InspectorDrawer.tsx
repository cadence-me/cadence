import { useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  Check,
  Copy,
  Pin,
  PinOff,
  Route,
  X,
} from "lucide-react";
import type {
  ArchBlock,
  ArchEdge,
  ArchitectureMapData,
  ContextNode,
  InternalModuleNode,
  UserFlow,
} from "../types";

export type SelectedEntity =
  | { kind: "context-node"; node: ContextNode }
  | { kind: "block"; block: ArchBlock }
  | { kind: "module"; module: InternalModuleNode; parentBlock: ArchBlock }
  | { kind: "edge"; edge: ArchEdge };

interface InspectorDrawerProps {
  data: ArchitectureMapData;
  selection: SelectedEntity;
  isPinned: boolean;
  blastRadiusActive: boolean;
  onClose: () => void;
  onDiveBlock: (blockId: string) => void;
  onDiveContext: () => void;
  onTogglePin: () => void;
  onToggleBlastRadius: () => void;
  onPlayUserFlow: (flow: UserFlow) => void;
}

export function InspectorDrawer({
  data,
  selection,
  isPinned,
  blastRadiusActive,
  onClose,
  onDiveBlock,
  onDiveContext,
  onTogglePin,
  onToggleBlastRadius,
  onPlayUserFlow,
}: InspectorDrawerProps) {
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const copyValue = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      setTimeout(() => setCopiedText((curr) => (curr === text ? null : curr)), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts; fail quietly.
    }
  };

  if (selection.kind === "edge") {
    const { edge } = selection;
    return (
      <aside className="arch-drawer" aria-label="Connection details">
        <div className="arch-drawer-header">
          <h2 className="arch-drawer-title">Connection</h2>
          <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close inspector">
            <X size={14} />
          </button>
        </div>
        <div className="arch-drawer-body">
          <div className="arch-section">
            <div style={{ fontSize: 15, fontWeight: 500 }}>{edge.label}</div>
            <div>
              <span className="arch-code-pill">{edge.codeLabel}</span>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
              {edge.lane === "inbound"
                ? "Inbound return lane of a parallel bi-directional connection."
                : edge.lane === "outbound"
                  ? "Outbound lane of a parallel bi-directional connection."
                  : "Directional data or control connection."}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span className="arch-code-pill">{edge.source}</span>
              <span style={{ color: "var(--ink-muted)" }}>→</span>
              <span className="arch-code-pill">{edge.target}</span>
            </div>
          </div>

          {(edge.evidencePaths?.length ?? 0) > 0 && (
            <div className="arch-section">
              <h3 className="arch-section-heading">Verified paths</h3>
              <ul className="arch-file-list">
                {edge.evidencePaths!.map((filePath) => (
                  <li key={filePath} className="arch-file-item">
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{filePath}</span>
                    <button
                      type="button"
                      className="arch-btn arch-btn-ghost arch-btn-icon"
                      onClick={() => copyValue(filePath)}
                      title="Copy file path"
                    >
                      {copiedText === filePath ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </aside>
    );
  }

  if (selection.kind === "context-node") {
    const { node } = selection;
    return (
      <aside className="arch-drawer" aria-label={node.title}>
        <div className="arch-drawer-header">
          <h2 className="arch-drawer-title">{node.title}</h2>
          <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close inspector">
            <X size={14} />
          </button>
        </div>
        <div className="arch-drawer-body">
          <div className="arch-section">
            <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>{node.role}</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="arch-code-pill"
                onClick={() => copyValue(node.id)}
                title="Copy handle"
              >
                <span>{node.id}</span>
                {copiedText === node.id ? <Check size={11} /> : <Copy size={11} />}
              </button>
              <span className="arch-code-pill">{node.codeName}</span>
            </div>
            {node.diveToAltitude === 1 && (
              <div>
                <button type="button" className="arch-btn" data-active="true" onClick={onDiveContext}>
                  <ArrowDownRight size={13} />
                  <span>Open system map (Altitude 1)</span>
                </button>
              </div>
            )}
          </div>

          <div className="arch-section">
            <h3 className="arch-section-heading">Verified paths</h3>
            <ul className="arch-file-list">
              {node.evidencePaths.map((filePath) => (
                <li key={filePath} className="arch-file-item">
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{filePath}</span>
                  <button
                    type="button"
                    className="arch-btn arch-btn-ghost arch-btn-icon"
                    onClick={() => copyValue(filePath)}
                  >
                    {copiedText === filePath ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </aside>
    );
  }

  if (selection.kind === "module") {
    const { module: mod, parentBlock } = selection;
    const interactions = mod.interactionIds
      .map((id) => data.interactionsById[id])
      .filter(Boolean);

    return (
      <aside className="arch-drawer" aria-label={mod.title}>
        <div className="arch-drawer-header">
          <h2 className="arch-drawer-title">{mod.title}</h2>
          <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close inspector">
            <X size={14} />
          </button>
        </div>
        <div className="arch-drawer-body">
          <div className="arch-section">
            <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>{mod.role}</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="arch-code-pill"
                onClick={() => copyValue(mod.id)}
                title="Copy module handle"
              >
                <span>{mod.id}</span>
                {copiedText === mod.id ? <Check size={11} /> : <Copy size={11} />}
              </button>
              <span className="arch-code-pill">{mod.codeName}</span>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
              <button
                type="button"
                className="arch-btn"
                data-active={isPinned ? "true" : "false"}
                onClick={onTogglePin}
              >
                {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                <span>{isPinned ? "Pinned to prompt" : "Pin to prompt"}</span>
              </button>
            </div>
          </div>

          <div className="arch-section">
            <h3 className="arch-section-heading">
              <span>Repository files</span>
              <span className="arch-count-badge">{mod.fileCount}</span>
            </h3>
            <ul className="arch-file-list">
              {mod.files.map((filePath) => (
                <li key={filePath} className="arch-file-item">
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{filePath}</span>
                  <button
                    type="button"
                    className="arch-btn arch-btn-ghost arch-btn-icon"
                    onClick={() => copyValue(filePath)}
                    title="Copy path"
                  >
                    {copiedText === filePath ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </li>
              ))}
            </ul>
            {mod.fileCount > mod.files.length && (
              <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                Showing {mod.files.length} of {mod.fileCount} files in this module.
              </div>
            )}
          </div>

          {interactions.length > 0 && (
            <div className="arch-section">
              <h3 className="arch-section-heading">
                <span>User interactions here</span>
                <span className="arch-count-badge">{interactions.length}</span>
              </h3>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {interactions.slice(0, 12).map((int) => (
                  <div
                    key={int.id}
                    style={{
                      padding: "7px 9px",
                      borderRadius: 8,
                      border: "1px solid var(--line)",
                      background: "var(--surface)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 3,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontWeight: 500, fontSize: 12 }}>{int.name}</span>
                      <span className="arch-code-pill">{int.id}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{int.intent}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {parentBlock.coupledEdits.length > 0 && (
            <div className="arch-section">
              <h3 className="arch-section-heading">Parent block coupled edits</h3>
              {parentBlock.coupledEdits.map((rule) => (
                <div key={rule.trigger} className="arch-blast-card">
                  <div style={{ fontWeight: 500 }}>{rule.trigger}</div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {rule.mustAlsoUpdate.map((p) => (
                      <span key={p} className="arch-code-pill">
                        {p}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    );
  }

  // Altitude-1 Block Inspector
  const { block } = selection;
  const relatedFlows = data.userFlows.filter((flow) =>
    flow.steps.some((step) => step.blockId === block.id),
  );

  return (
    <aside className="arch-drawer" aria-label={block.title}>
      <div className="arch-drawer-header">
        <h2 className="arch-drawer-title">{block.title}</h2>
        <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close inspector">
          <X size={14} />
        </button>
      </div>

      <div className="arch-drawer-body">
        <div className="arch-section">
          <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>{block.role}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="arch-code-pill"
              onClick={() => copyValue(block.id)}
              title="Copy stable handle"
            >
              <span>{block.id}</span>
              {copiedText === block.id ? <Check size={11} /> : <Copy size={11} />}
            </button>
            <span className="arch-code-pill">{block.codeName}</span>
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
            <button
              type="button"
              className="arch-btn"
              data-active="true"
              onClick={() => onDiveBlock(block.id)}
            >
              <ArrowDownRight size={13} />
              <span>Dive inside ({block.stats.moduleCount} modules)</span>
            </button>

            <button
              type="button"
              className="arch-btn"
              data-active={blastRadiusActive ? "true" : "false"}
              onClick={onToggleBlastRadius}
              title="Highlight connected blocks and coupled-edit dependencies"
            >
              <AlertTriangle size={13} />
              <span>Blast radius</span>
            </button>

            <button
              type="button"
              className="arch-btn"
              data-active={isPinned ? "true" : "false"}
              onClick={onTogglePin}
            >
              {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
              <span>{isPinned ? "Pinned" : "Pin to prompt"}</span>
            </button>
          </div>
        </div>

        {block.coupledEdits.length > 0 && (
          <div className="arch-section">
            <h3 className="arch-section-heading">Coupled edits & required checks</h3>
            {block.coupledEdits.map((rule) => (
              <div key={rule.trigger} className="arch-blast-card">
                <div style={{ fontWeight: 500 }}>{rule.trigger}</div>
                <div style={{ fontSize: 11.5 }}>Also update:</div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {rule.mustAlsoUpdate.map((p) => (
                    <span key={p} className="arch-code-pill">
                      {p}
                    </span>
                  ))}
                </div>
                <div style={{ fontSize: 11.5 }}>Run checks:</div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {rule.checks.map((cmd) => (
                    <span key={cmd} className="arch-code-pill">
                      {cmd}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="arch-section">
          <h3 className="arch-section-heading">
            <span>Key repository paths</span>
            <span className="arch-count-badge">{block.stats.fileCount} files</span>
          </h3>
          <ul className="arch-file-list">
            {block.evidencePaths.map((filePath) => (
              <li key={filePath} className="arch-file-item">
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{filePath}</span>
                <button
                  type="button"
                  className="arch-btn arch-btn-ghost arch-btn-icon"
                  onClick={() => copyValue(filePath)}
                  title="Copy path"
                >
                  {copiedText === filePath ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </li>
            ))}
          </ul>
        </div>

        {relatedFlows.length > 0 && (
          <div className="arch-section">
            <h3 className="arch-section-heading">
              <span>User flows passing through here</span>
              <span className="arch-count-badge">{relatedFlows.length}</span>
            </h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {relatedFlows.slice(0, 8).map((flow) => (
                <button
                  key={flow.id}
                  type="button"
                  className="arch-flow-item"
                  onClick={() => onPlayUserFlow(flow)}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 500, fontSize: 12.5 }}>{flow.title}</span>
                    <span className="arch-count-badge">{flow.interactionCount}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{flow.subtitle}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {relatedFlows.length === 0 && (
          <div className="arch-section">
            <div style={{ fontSize: 12, color: "var(--ink-muted)", display: "flex", alignItems: "center", gap: 6 }}>
              <Route size={13} />
              <span>Open Flows to trace behind-the-scenes jobs through this block.</span>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
