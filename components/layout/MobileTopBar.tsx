"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Menu } from "lucide-react";

const AGENT_SLOT_ID = "mobile-agent-slot";
/** A link or button around the avatar; its round edge carries the focus ring. */
export const MOBILE_AGENT_CLASS =
  "flex rounded-full focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
export const MOBILE_AGENT_SIZE = 72;

/**
 * The top bar under 1024px, on the web and the Mac: the menu button on the left and the
 * agent in the centre, on the wave line, with 16px above it and 8px below. `agent` is the resting avatar; a page with a live
 * one (Timeline, Chat) puts it here with `MobileAgentPortal`, which hides the resting one.
 */
export function MobileTopBar({ menuOpen, menuId, onOpenMenu, agent, accessory, showWave = true, dividerOpacity = 1 }: Readonly<{
  menuOpen: boolean;
  menuId: string;
  onOpenMenu: () => void;
  agent?: ReactNode;
  accessory?: ReactNode;
  showWave?: boolean;
  dividerOpacity?: number;
}>) {
  return (
    <header className="sticky top-0 z-40 flex h-24 items-center justify-between bg-card px-4 pt-2 lg:hidden">
      {showWave ? (
        <span
          aria-hidden="true"
          data-mobile-wave
          className="pointer-events-none absolute inset-x-0 bottom-0 top-2 bg-[length:100%_auto] bg-center bg-no-repeat"
          style={{ backgroundImage: "url(/brand/cadence-page-banner-lines-dots.png)" }}
        />
      ) : null}
      <button
        type="button"
        aria-label="Open navigation"
        aria-expanded={menuOpen}
        aria-controls={menuId}
        onClick={(event) => { event.currentTarget.focus(); onOpenMenu(); }}
        className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line bg-card transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none"
      >
        <Menu aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
      </button>
      <div className="group/agent absolute bottom-2 left-1/2 -translate-x-1/2">
        <div className="group-has-[[data-mobile-agent-live]]/agent:hidden">{agent}</div>
        <div id={AGENT_SLOT_ID} />
      </div>
      {accessory ? <div className="relative">{accessory}</div> : null}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-line transition-opacity duration-150 ease-out motion-reduce:transition-none"
        style={{ opacity: dividerOpacity }}
      />
    </header>
  );
}

const noSubscription = () => () => {};

/** Puts a page's live agent in the top bar. Renders nothing where there is no bar. */
export function MobileAgentPortal({ children }: Readonly<{ children: ReactNode }>) {
  const slot = useSyncExternalStore(noSubscription, () => document.getElementById(AGENT_SLOT_ID), () => null);
  return slot ? createPortal(<div className="flex" data-mobile-agent-live>{children}</div>, slot) : null;
}
