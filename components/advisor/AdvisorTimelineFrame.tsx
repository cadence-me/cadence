"use client";

import { useMemo, type ReactNode } from "react";

import { defaultWebDailyBriefClient } from "@/lib/ui/daily-brief";
import type { AdvisorTipLink } from "@cadence/core/types/advisor-tips";
import type { AdvisorClient } from "@/lib/ui/advisor";
import { TIMELINE_RELOAD_SLOT_ID } from "@/components/timeline/TimelineReloadLine";
import { AdvisorProvider, useAdvisor } from "./AdvisorProvider";
import { AdvisorPanel, AdvisorWindow } from "./AdvisorParts";

/**
 * Advisor plan Phase 4 (4E) + November 24, 2026 speech-pill revision, for the Timeline
 * on the web and the Mac: the wave banner with the advisor horse + speech pill centred on it
 * (in the top bar under 1024px), the page and the panel. Without a client (a Mac
 * not linked to an account) the page shows `fallbackBanner` and nothing of the advisor.
 */
export function AdvisorTimelineFrame({
  client,
  banner,
  fallbackBanner,
  chatHref = null,
  onOpenLink,
  children,
}: Readonly<{
  client: AdvisorClient | null | undefined;
  /** How a tip's link opens (the Mac goes to its Behaviors screen); the web loads the Behaviors page. */
  onOpenLink?: (link: AdvisorTipLink) => void;
  /** The banner's wave line with no horse; the advisor horse straddles it. */
  banner: ReactNode;
  /** The old banner with its horse, for a page with no advisor. */
  fallbackBanner?: ReactNode;
  chatHref?: string | null;
  children: ReactNode;
}>) {
  return (
    <AdvisorProvider client={client} chatHref={chatHref} onOpenLink={onOpenLink}>
      <AdvisorColumn banner={client ? banner : fallbackBanner ?? banner}>{children}</AdvisorColumn>
      <AdvisorPanel />
    </AdvisorProvider>
  );
}

function AdvisorColumn({ banner, children }: Readonly<{ banner: ReactNode; children: ReactNode }>) {
  const advisor = useAdvisor();
  return (
    <div className={["flex w-full flex-col", advisor?.panelOpen ? "xl:pr-[26rem]" : ""].join(" ")} data-advisor-column>
      <div id={TIMELINE_RELOAD_SLOT_ID} />
      {advisor ? (
        <div className="relative">
          {/* 48px is the centre of the 72px horse under its 12px padding; the banner's own 4px top padding takes off 2px. */}
          <div className="pointer-events-none absolute inset-x-0 top-[46px] -translate-y-1/2" aria-hidden="true">
            {banner}
          </div>
          <AdvisorWindow />
        </div>
      ) : (
        banner
      )}
      {children}
    </div>
  );
}

/** The web Timeline's frame: the signed-in person's advisor through the web brief client. */
export function WebAdvisorTimelineFrame({ banner, chatHref = null, children }: Readonly<{ banner: ReactNode; chatHref?: string | null; children: ReactNode }>) {
  const client = useMemo(() => defaultWebDailyBriefClient().advisor ?? null, []);
  return <AdvisorTimelineFrame client={client} banner={banner} chatHref={chatHref}>{children}</AdvisorTimelineFrame>;
}
