import { ArrowDownRight, ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import type { ActiveFlow } from "../types";

interface FlowPlaybackBarProps {
  activeFlow: ActiveFlow;
  stepIndex: number;
  isPlaying: boolean;
  onPrev: () => void;
  onNext: () => void;
  onTogglePlay: () => void;
  onZoomIntoStep: () => void;
  onClose: () => void;
}

export function FlowPlaybackBar({
  activeFlow,
  stepIndex,
  isPlaying,
  onPrev,
  onNext,
  onTogglePlay,
  onZoomIntoStep,
  onClose,
}: FlowPlaybackBarProps) {
  const steps = activeFlow.flow.steps;
  const current = steps[stepIndex];
  if (!current) return null;

  const flowLabel =
    activeFlow.category === "user" ? "User flow" : "Behind-the-scenes flow";

  return (
    <div className="arch-playback-bar" role="region" aria-label="Flow playback controls">
      <div className="arch-playback-top">
        <div className="arch-playback-step-title">
          <span className="arch-playback-num">{stepIndex + 1}</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {activeFlow.flow.title} — {current.title}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <span className="arch-count-badge">
            {stepIndex + 1} / {steps.length}
          </span>
          <button type="button" className="arch-btn arch-btn-ghost arch-btn-icon" onClick={onClose} aria-label="Stop flow playback">
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="arch-playback-caption">{current.caption}</div>

      <div className="arch-playback-actions">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span className="arch-count-badge">{flowLabel}</span>
          <span className="arch-code-pill">{current.blockId}</span>
          {current.codeNote && <span className="arch-code-pill">{current.codeNote}</span>}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <button
            type="button"
            className="arch-btn arch-btn-icon"
            onClick={onPrev}
            disabled={stepIndex === 0}
            title="Previous step (←)"
            aria-label="Previous step"
          >
            <ChevronLeft size={13} />
          </button>
          <button
            type="button"
            className="arch-btn"
            onClick={onTogglePlay}
            title={isPlaying ? "Pause playback" : "Auto-play steps"}
          >
            {isPlaying ? <Pause size={12} /> : <Play size={12} />}
            <span>{isPlaying ? "Pause" : "Play"}</span>
          </button>
          <button
            type="button"
            className="arch-btn arch-btn-icon"
            onClick={onNext}
            disabled={stepIndex >= steps.length - 1}
            title="Next step (→)"
            aria-label="Next step"
          >
            <ChevronRight size={13} />
          </button>
          <button
            type="button"
            className="arch-btn"
            data-active="true"
            onClick={onZoomIntoStep}
            title="Dive into Altitude 2 for this step's block"
          >
            <ArrowDownRight size={12} />
            <span>Zoom into step</span>
          </button>
        </div>
      </div>
    </div>
  );
}
