import {
  ChevronRight,
  Code2,
  Layers,
  Moon,
  Pin,
  Route,
  Search,
  Sun,
  SunMoon,
} from "lucide-react";
import type { Altitude, SurfaceFilter, ThemeMode } from "../types";

interface TopBarProps {
  altitude: Altitude;
  zoomedBlockTitle: string | null;
  surfaceFilter: SurfaceFilter;
  showCodeNames: boolean;
  sidebarOpen: boolean;
  activeDrawer: "inspector" | "flows" | "pinboard" | null;
  pinnedCount: number;
  totalFlowsCount: number;
  themeMode: ThemeMode;
  onSetAltitude: (alt: Altitude) => void;
  onSurfaceChange: (filter: SurfaceFilter) => void;
  onToggleCodeNames: () => void;
  onToggleSidebar: () => void;
  onOpenSearch: () => void;
  onToggleDrawer: (drawer: "flows" | "pinboard") => void;
  onCycleTheme: () => void;
}

const SURFACES: { id: SurfaceFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "shared", label: "Shared" },
  { id: "web", label: "Web" },
  { id: "mac", label: "Mac" },
  { id: "mcp", label: "MCP" },
];

export function TopBar({
  altitude,
  zoomedBlockTitle,
  surfaceFilter,
  showCodeNames,
  sidebarOpen,
  activeDrawer,
  pinnedCount,
  totalFlowsCount,
  themeMode,
  onSetAltitude,
  onSurfaceChange,
  onToggleCodeNames,
  onToggleSidebar,
  onOpenSearch,
  onToggleDrawer,
  onCycleTheme,
}: TopBarProps) {
  const themeLabel =
    themeMode === "system" ? "System theme" : themeMode === "dark" ? "Dark theme" : "Light theme";

  return (
    <header className="arch-topbar">
      <div className="arch-topbar-left">
        <button
          type="button"
          className="arch-btn arch-btn-icon"
          data-active={sidebarOpen ? "true" : "false"}
          onClick={onToggleSidebar}
          title="Toggle layers stack"
          aria-label="Toggle layers stack"
        >
          <Layers size={14} />
        </button>

        <div className="arch-brand">
          <span className="arch-brand-dot" aria-hidden="true" />
          <span className="arch-hide-mobile">Cadence architecture</span>
        </div>

        <nav className="arch-breadcrumbs" aria-label="Altitude breadcrumb">
          <button
            type="button"
            className="arch-crumb-btn"
            aria-current={altitude === 0 ? "page" : undefined}
            onClick={() => onSetAltitude(0)}
          >
            Context
          </button>
          <ChevronRight size={12} />
          <button
            type="button"
            className="arch-crumb-btn"
            aria-current={altitude === 1 ? "page" : undefined}
            onClick={() => onSetAltitude(1)}
          >
            System map
          </button>
          {altitude === 2 && zoomedBlockTitle && (
            <>
              <ChevronRight size={12} />
              <span className="arch-crumb-btn" aria-current="page">
                {zoomedBlockTitle}
              </span>
              <span className="arch-kbd" title="Press Escape to zoom out">
                Esc
              </span>
            </>
          )}
        </nav>
      </div>

      <div className="arch-topbar-center">
        <div className="arch-segmented" role="group" aria-label="Filter by surface">
          {SURFACES.map((surface) => (
            <button
              key={surface.id}
              type="button"
              className="arch-seg-btn"
              data-active={surfaceFilter === surface.id ? "true" : "false"}
              onClick={() => onSurfaceChange(surface.id)}
            >
              {surface.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="arch-btn"
          data-active={showCodeNames ? "true" : "false"}
          onClick={onToggleCodeNames}
          title="Switch between plain-English labels and codebase identifiers"
        >
          <Code2 size={13} />
          <span>{showCodeNames ? "Show code names" : "Plain English"}</span>
        </button>
      </div>

      <div className="arch-topbar-right">
        <button
          type="button"
          className="arch-btn"
          onClick={onOpenSearch}
          title="Search blocks, files, and flows (Cmd+K or /)"
          aria-label="Search architecture"
        >
          <Search size={13} />
          <span className="arch-hide-mobile">Search</span>
          <span className="arch-kbd arch-hide-mobile">⌘K</span>
        </button>

        <button
          type="button"
          className="arch-btn"
          data-active={activeDrawer === "flows" ? "true" : "false"}
          onClick={() => onToggleDrawer("flows")}
          aria-label="Flows"
        >
          <Route size={13} />
          <span className="arch-hide-mobile">Flows</span>
          <span className="arch-count-badge">{totalFlowsCount}</span>
        </button>

        <button
          type="button"
          className="arch-btn"
          data-active={activeDrawer === "pinboard" ? "true" : "false"}
          onClick={() => onToggleDrawer("pinboard")}
          aria-label="Pinboard"
        >
          <Pin size={13} />
          <span className="arch-hide-mobile">Pinboard</span>
          {pinnedCount > 0 && <span className="arch-count-badge">{pinnedCount}</span>}
        </button>

        <button
          type="button"
          className="arch-btn arch-btn-icon"
          onClick={onCycleTheme}
          title={`Theme: ${themeLabel} (click to switch)`}
          aria-label={`Theme: ${themeLabel}`}
        >
          {themeMode === "dark" ? (
            <Moon size={14} />
          ) : themeMode === "light" ? (
            <Sun size={14} />
          ) : (
            <SunMoon size={14} />
          )}
        </button>
      </div>
    </header>
  );
}
