"use client";

import { useState, type ReactNode } from "react";

import { ChatThinkingHorse } from "@/components/chat/ChatThinkingHorse";
import { Notice } from "@/components/feedback/Notice";
import { TIMELINE_RELOAD_GAP } from "@/components/timeline/mobile-pull-to-refresh";

export type ReloadNoticeId = "timeline.reloaded" | "timeline.reload-incomplete" | "timeline.reload-offline";

/** Where `AdvisorTimelineFrame` lets the gap open: above the whole page, right under the top bar. */
export const TIMELINE_RELOAD_SLOT_ID = "timeline-reload-slot";

/** A little larger than in Chat, where it sits in a line of text. */
const HORSE_SCALE = 1.25;

/**
 * The gap that opens above the Timeline during and after a reload, on the web and the Mac.
 * It pushes the page down: by the finger while `pull` is set, then to a fixed height. The
 * horse stands still during a pull, and gallops once a release would reload and while the
 * reload runs. The result then shows in its notice style and the gap closes.
 */
export function TimelineReloadLine({ result, feedback, pull = null }: Readonly<{
  result: ReloadNoticeId | null;
  /** The words beside the horse; null when nothing is happening. */
  feedback: string | null;
  pull?: Readonly<{ offset: number; progress: number }> | null;
}>) {
  const open = result !== null || feedback !== null;
  const content = result ?? feedback;
  // What was last shown stays while the gap closes over it.
  const [last, setLast] = useState<Readonly<{ content: string | null; node: ReactNode }>>({ content: null, node: null });
  const still = pull !== null && pull.progress < 1;
  const node = result
    ? <Notice id={result} announce={false} size="small" />
    : (
      <>
        <span
          className={still ? "[&_*]:[animation-play-state:paused]!" : undefined}
          style={{ opacity: pull?.progress ?? 1, transform: `scale(${HORSE_SCALE * (0.7 + 0.3 * (pull?.progress ?? 1))})` }}
        >
          <ChatThinkingHorse />
        </span>
        <p className="text-muted-readable">{feedback}</p>
      </>
    );
  if (open && last.content !== content) setLast({ content, node });

  return (
    <div
      aria-live="polite"
      role="status"
      data-timeline-reload-line={open ? "open" : "closed"}
      className={[
        "relative w-full overflow-hidden text-xs leading-5 [overflow-anchor:none]",
        open ? "visible" : "invisible",
        pull ? "" : "transition-[height,visibility] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none",
      ].join(" ")}
      style={{ height: pull ? pull.offset : open ? TIMELINE_RELOAD_GAP : 0 }}
    >
      <div
        className="absolute inset-x-0 bottom-0 flex h-full flex-col items-center justify-center gap-1 px-4 text-center"
        style={{ minHeight: TIMELINE_RELOAD_GAP }}
      >
        {open ? node : last.node}
      </div>
    </div>
  );
}
