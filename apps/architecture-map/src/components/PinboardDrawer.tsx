import { useMemo, useState } from "react";
import { Check, Copy, Trash2, X } from "lucide-react";
import { buildPromptReferenceSnippet } from "../lib/prompt-reference";
import type { ArchitectureMapData, PinnedItem } from "../types";

interface PinboardDrawerProps {
  data: ArchitectureMapData;
  pinnedItems: PinnedItem[];
  onClose: () => void;
  onRemoveItem: (item: PinnedItem) => void;
  onClearAll: () => void;
}

export function PinboardDrawer({
  data,
  pinnedItems,
  onClose,
  onRemoveItem,
  onClearAll,
}: PinboardDrawerProps) {
  const [copied, setCopied] = useState(false);

  const snippet = useMemo(
    () => buildPromptReferenceSnippet(data, pinnedItems),
    [data, pinnedItems],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in non-secure context; textarea remains selectable.
    }
  };

  return (
    <aside className="arch-drawer" aria-label="Prompt reference pinboard">
      <div className="arch-drawer-header">
        <h2 className="arch-drawer-title">Prompt pinboard</h2>
        <button type="button" className="arch-btn arch-btn-icon" onClick={onClose} aria-label="Close pinboard">
          <X size={14} />
        </button>
      </div>

      <div className="arch-drawer-body">
        <div className="arch-section">
          <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
            Pin blocks, zoomed-in modules, or flows to copy a clean prompt reference with exact handles, verified paths, and coupled-edit checks.
          </div>

          {pinnedItems.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {pinnedItems.map((item) => {
                const key = `${item.kind}:${item.id}`;
                return (
                  <div
                    key={key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 9px",
                      borderRadius: 8,
                      border: "1px solid var(--line)",
                      background: "var(--surface)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.title}
                      </div>
                      <span className="arch-code-pill" style={{ marginTop: 2 }}>
                        {item.id}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="arch-btn arch-btn-ghost arch-btn-icon"
                      onClick={() => onRemoveItem(item)}
                      title="Remove from pinboard"
                      aria-label={`Remove ${item.title}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="arch-section">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h3 className="arch-section-heading">Copyable Markdown</h3>
            <div style={{ display: "flex", gap: 6 }}>
              {pinnedItems.length > 0 && (
                <button type="button" className="arch-btn arch-btn-ghost" onClick={onClearAll}>
                  <Trash2 size={12} />
                  <span>Clear</span>
                </button>
              )}
              <button
                type="button"
                className="arch-btn"
                data-active={copied ? "true" : "false"}
                onClick={handleCopy}
                disabled={pinnedItems.length === 0}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? "Copied" : "Copy snippet"}</span>
              </button>
            </div>
          </div>

          <textarea
            className="arch-textarea"
            readOnly
            value={snippet}
            aria-label="Prompt reference Markdown snippet"
          />
        </div>
      </div>
    </aside>
  );
}
