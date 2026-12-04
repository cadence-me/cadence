import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import type { ArchitectureMapData, SystemFlow, UserFlow } from "../types";

export type SearchJumpTarget =
  | { type: "block"; blockId: string }
  | { type: "module"; blockId: string; moduleId: string }
  | { type: "user-flow"; flow: UserFlow }
  | { type: "system-flow"; flow: SystemFlow };

interface SearchResultItem {
  id: string;
  label: string;
  subtitle: string;
  codeTag: string;
  badge: string;
  target: SearchJumpTarget;
}

interface SearchModalProps {
  data: ArchitectureMapData;
  onClose: () => void;
  onSelect: (target: SearchJumpTarget) => void;
}

export function SearchModal({ data, onClose, onSelect }: SearchModalProps) {
  const [query, setQuery] = useState("");
  const [focusedIndex, setFocusedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allItems = useMemo<SearchResultItem[]>(() => {
    const items: SearchResultItem[] = [];

    for (const block of data.blocks) {
      items.push({
        id: `block:${block.id}`,
        label: block.title,
        subtitle: block.role,
        codeTag: block.id,
        badge: "System block",
        target: { type: "block", blockId: block.id },
      });

      const internal = data.internals[block.id];
      for (const mod of internal?.nodes ?? []) {
        items.push({
          id: `module:${mod.id}`,
          label: `${block.title} › ${mod.title}`,
          subtitle: mod.files.slice(0, 3).join(", "),
          codeTag: mod.codeName,
          badge: "Module",
          target: { type: "module", blockId: block.id, moduleId: mod.id },
        });
      }
    }

    for (const flow of data.systemFlows) {
      items.push({
        id: `sys:${flow.id}`,
        label: flow.title,
        subtitle: flow.subtitle,
        codeTag: flow.id,
        badge: "Behind the scenes",
        target: { type: "system-flow", flow },
      });
    }

    for (const flow of data.userFlows) {
      items.push({
        id: `uf:${flow.id}`,
        label: flow.title,
        subtitle: `${flow.areaTitle} · ${flow.interactionIds.slice(0, 4).join(", ")}`,
        codeTag: flow.featureId ?? flow.id,
        badge: "User flow",
        target: { type: "user-flow", flow },
      });
    }

    for (const journey of data.journeys) {
      items.push({
        id: `journey:${journey.id}`,
        label: journey.title,
        subtitle: journey.subtitle,
        codeTag: journey.journeyId ?? journey.id,
        badge: "Journey",
        target: { type: "user-flow", flow: journey },
      });
    }

    // Index every individual INT-* interaction so searching e.g. "INT-PERIOD-001" jumps straight to its flow
    const flowByFeature = new Map(data.userFlows.map((f) => [f.featureId, f]));
    for (const interaction of Object.values(data.interactionsById)) {
      const parentFlow = flowByFeature.get(interaction.feature);
      if (!parentFlow) continue;
      items.push({
        id: `int:${interaction.id}`,
        label: interaction.name,
        subtitle: interaction.intent,
        codeTag: interaction.id,
        badge: "Interaction",
        target: { type: "user-flow", flow: parentFlow },
      });
    }

    return items;
  }, [data]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 24);
    const terms = q.split(/\s+/).filter(Boolean);
    return allItems
      .filter((item) => {
        const hay = `${item.label} ${item.subtitle} ${item.codeTag} ${item.badge}`.toLowerCase();
        return terms.every((term) => hay.includes(term));
      })
      .slice(0, 40);
  }, [allItems, query]);

  const safeFocusIndex = Math.min(focusedIndex, Math.max(0, filtered.length - 1));

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocusedIndex((idx) => Math.min(idx + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocusedIndex((idx) => Math.max(0, idx - 1));
    } else if (event.key === "Enter" && filtered[safeFocusIndex]) {
      event.preventDefault();
      onSelect(filtered[safeFocusIndex].target);
    }
  };

  return (
    <div
      className="arch-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search architecture"
      onClick={onClose}
    >
      <div
        className="arch-search-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="arch-search-input-row">
          <Search size={15} style={{ color: "var(--ink-muted)" }} />
          <input
            ref={inputRef}
            type="text"
            className="arch-search-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFocusedIndex(0);
            }}
            placeholder="Jump to a block, file, module, INT-* handle, or flow..."
          />
          <button type="button" className="arch-btn arch-btn-ghost arch-btn-icon" onClick={onClose} aria-label="Close search">
            <X size={14} />
          </button>
        </div>

        <div className="arch-search-results">
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className="arch-search-row"
              data-focused={idx === safeFocusIndex ? "true" : "false"}
              onMouseEnter={() => setFocusedIndex(idx)}
              onClick={() => onSelect(item.target)}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.label}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.subtitle}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <span className="arch-code-pill">{item.codeTag}</span>
                <span className="arch-count-badge">{item.badge}</span>
              </div>
            </button>
          ))}
          {filtered.length === 0 && (
            <div style={{ padding: 18, textAlign: "center", color: "var(--ink-muted)", fontSize: 12 }}>
              No architecture handles, files, or flows match “{query}”.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
