"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ADVISOR_RECENT_TIPS, type AdvisorTip, type AdvisorTipReaction, type AdvisorTipResearch } from "@cadence/core/types/advisor-tips";
import type { ScheduleProposalAnswer, ScheduleProposalView } from "@cadence/core/types/behavior-change-proposals";
import type { AlongsidePairingGuesses } from "@cadence/core/types/brief-moves";
import { alongsidePairingGuessNote } from "@cadence/core/resolvers/alongside.resolver";
import { noticeText } from "@cadence/core/notices";

import {
  TIP_REACTION_OUTCOME,
  advisorBubbleTeaser,
  audienceLabel,
  evidenceKindLabel,
  evidenceStrengthLabel,
} from "@/lib/ui/advisor";
import { AlertNotice } from "@/components/feedback/AlertNotice";
import { MOBILE_AGENT_CLASS, MOBILE_AGENT_SIZE, MobileAgentPortal } from "@/components/layout/MobileTopBar";
import { AdvisorAvatar } from "./AdvisorAvatar";
import { useAdvisor, useAdvisorBriefTarget } from "./AdvisorProvider";
import windowStyles from "./advisor-window.module.css";

/**
 * Advisor plan Phase 4 (4E) + November 24, 2026 speech-pill revision: the window horse
 * straddling the top wave banner (with a speech pill when something waits) and the advisor
 * panel. Text-like per DESIGN.md: actions are underlined text, outcomes italic, small notes
 * grey, errors one red line.
 */

const LINK = "text-left underline underline-offset-2 disabled:no-underline disabled:opacity-60";
/** Global anchor styles win over utility classes, so links set their underline inline. */
const ANCHOR_STYLE = { textDecoration: "underline", textUnderlineOffset: 2 } as const;

/**
 * The round "window" avatar: the whole head shows and the neck runs out of the bottom, so it never looks cropped.
 * Its state and gesture come from the advisor (`advisor-avatar.resolver`); outside an advisor it rests.
 */
export function AdvisorHorse({ size }: Readonly<{ size: number }>) {
  const avatar = useAdvisor()?.avatar;
  return <AdvisorAvatar size={size} state={avatar?.state} gesture={avatar?.gesture} />;
}

/**
 * The 72px advisor horse on the wave line. On wide screens it straddles the banner and
 * scrolls with the page, with the speech pill to its right. Under 1024px it sits in the
 * centre of the sticky top bar, with the speech pill below the bar. When nothing waits (or the panel is open), the
 * speech pill disappears and the quiet "Advisor" label sits under the horse.
 */
export function AdvisorWindow() {
  const advisor = useAdvisor();
  if (!advisor) return null;
  const { hasNew, item, panelOpen, openPanel, closePanel } = advisor;
  const teaser = hasNew && item && !panelOpen ? advisorBubbleTeaser(item) : null;
  const ariaLabel = teaser
    ? `Open the advisor: ${teaser}`
    : panelOpen
      ? "Close the advisor"
      : "Open the advisor";
  const toggle = panelOpen ? closePanel : openPanel;

  return (
    <div className={[windowStyles.window, "relative z-10 flex justify-center px-4 pb-2 pt-2 lg:pt-3"].join(" ")}>
      {/* Phones and narrow windows: the horse is in the top bar and stays in view; its pill scrolls with the page. */}
      <MobileAgentPortal>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={panelOpen}
          aria-label={ariaLabel}
          className={MOBILE_AGENT_CLASS}
          data-advisor-window
        >
          <AdvisorHorse size={MOBILE_AGENT_SIZE} />
        </button>
      </MobileAgentPortal>
      {teaser ? (
        <button type="button" onClick={openPanel} aria-label={ariaLabel} className={[windowStyles.trigger, "lg:hidden"].join(" ")}>
          <span className={[windowStyles.pill, windowStyles.tailTop].join(" ")} data-advisor-bubble={item!.kind}>
            <span>{teaser}</span>
            <span aria-hidden="true" className={windowStyles.arrow}>→</span>
          </span>
        </button>
      ) : (
        <span aria-hidden="true" className="text-xs leading-4 text-muted-readable lg:hidden">Advisor</span>
      )}

      {/* Desktop and the Mac: 72px horse, always centered; the speech pill hangs off its right side when waiting. */}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={panelOpen}
        aria-label={ariaLabel}
        className={[
          windowStyles.trigger,
          teaser ? "relative hidden items-center lg:flex" : "hidden flex-col items-center gap-1 lg:flex",
        ].join(" ")}
        data-advisor-window
      >
        <AdvisorHorse size={72} />
        {teaser ? (
          <span className={[windowStyles.pill, windowStyles.tailLeft].join(" ")} data-advisor-bubble={item!.kind}>
            <span>{teaser}</span>
            <span aria-hidden="true" className={windowStyles.arrow}>→</span>
          </span>
        ) : (
          <span className="bg-background px-1 text-xs leading-4 text-muted-readable">Advisor</span>
        )}
      </button>
    </div>
  );
}

type ActionLinkItem = Readonly<{
  key: string;
  node: ReactNode;
}>;

/** Inline action links separated by middots; wraps cleanly at item boundaries without overflowing the sidebar. */
function ActionLinks({ items, className }: Readonly<{ items: readonly ActionLinkItem[]; className?: string }>) {
  if (items.length === 0) return null;
  return (
    <p className={["flex flex-wrap items-baseline gap-x-1.5", className].filter(Boolean).join(" ")} data-advisor-actions>
      {items.map((item, index) => (
        <span key={item.key} className="inline-flex max-w-full items-baseline gap-x-1.5">
          {item.node}
          {index < items.length - 1 ? <span aria-hidden="true">·</span> : null}
        </span>
      ))}
    </p>
  );
}

function Outcome({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="italic text-foreground" role="status">{children}</p>;
}

/** Audit fix 11 (D33): a schedule pairing that rests on Cadence's guesses says so, quietly. */
function PairingGuessNote({ guesses }: Readonly<{ guesses: AlongsidePairingGuesses | undefined }>) {
  const kind = alongsidePairingGuessNote(guesses);
  return kind ? <p className="text-xs leading-5 text-muted-readable" data-advisor-pairing-guess>{noticeText("alongside.pairing-guess", { kind })}</p> : null;
}

function ErrorLine({ text }: Readonly<{ text: string | null }>) {
  return text ? <AlertNotice kind="write_refused" variant="inline" size="compact">{text}</AlertNotice> : null;
}

/** The "Why this?" research card, under the tip with a 1px left rule. */
export function ResearchCard({ research, full }: Readonly<{ research: AdvisorTipResearch; full: boolean }>) {
  const audience = audienceLabel(research.audience);
  return (
    <div className="mt-2 border-l border-line pl-3" data-advisor-card>
      <p className="break-words text-foreground [overflow-wrap:anywhere]">{research.claim}</p>
      {research.source.url
        ? <p><a href={research.source.url} target="_blank" rel="noreferrer" style={ANCHOR_STYLE} className="break-words [overflow-wrap:anywhere]">{research.source.citation || research.source.url}</a></p>
        : research.source.citation ? <p className="break-words [overflow-wrap:anywhere]">{research.source.citation}</p> : null}
      <p className="text-xs leading-5 text-muted-readable">{evidenceKindLabel(research.source.kind)} · {evidenceStrengthLabel(research.strength)}</p>
      {full && audience ? <p className="break-words text-xs leading-5 text-muted-readable [overflow-wrap:anywhere]">Applies to: {audience}</p> : null}
      {full && research.limitation ? <p className="break-words text-xs leading-5 text-muted-readable [overflow-wrap:anywhere]">Limitation: {research.limitation}</p> : null}
    </div>
  );
}

/** Today's tip with its links. The line offers three reactions; the panel adds "Don’t suggest this again". */
function TipBlock({ full }: Readonly<{ full: boolean }>) {
  const advisor = useAdvisor();
  const state = advisor?.tip;
  if (!advisor || !state) return null;
  const { tip, pending, error, answeredHere } = state;
  const reactions: readonly [AdvisorTipReaction, string][] = full
    ? [["helpful", "Helpful"], ["not_now", "Not now"], ["dont_suggest", "Don’t suggest this again"]]
    : [["helpful", "Helpful"], ["not_now", "Not now"]];
  const answered = tip.reaction !== null;
  const helpfulLinks: ActionLinkItem[] = [
    ...(tip.link ? [{ key: "link", node: <TipLinkButton tip={tip} /> }] : []),
    ...(!advisor.researchOpen
      ? [{ key: "why", node: <button type="button" className={LINK} onClick={advisor.toggleResearch}>Why this?</button> }]
      : []),
  ];
  const actionItems: ActionLinkItem[] = [
    ...(tip.link ? [{ key: "link", node: <TipLinkButton tip={tip} /> }] : []),
    {
      key: "why",
      node: (
        <button type="button" className={LINK} onClick={advisor.toggleResearch} aria-expanded={advisor.researchOpen}>
          {advisor.researchOpen ? "Hide research" : "Why this?"}
        </button>
      ),
    },
    ...reactions.map(([reaction, label]) => ({
      key: reaction,
      node: (
        <button type="button" className={LINK} disabled={pending !== null} onClick={() => advisor.react(reaction)}>
          {label}
        </button>
      ),
    })),
  ];
  return (
    <div className="min-w-0 text-sm leading-6" data-advisor-tip={tip.id}>
      <p className="break-words text-foreground [overflow-wrap:anywhere]">{tip.text}</p>
      {advisor.researchOpen ? <ResearchCard research={tip.research} full={full} /> : null}
      {answered && (answeredHere || tip.reaction === "helpful") ? (
        <>
          <Outcome>{TIP_REACTION_OUTCOME[tip.reaction!]}</Outcome>
          {tip.reaction === "helpful" ? <ActionLinks items={helpfulLinks} /> : null}
        </>
      ) : (
        <ActionLinks items={actionItems} />
      )}
      <ErrorLine text={error} />
    </div>
  );
}

/** A tip's link: "Set a length", "Change the set time", "Open Needs decision". */
function TipLinkButton({ tip }: Readonly<{ tip: AdvisorTip }>) {
  const advisor = useAdvisor();
  const link = tip.link;
  if (!advisor || !link) return null;
  return <button type="button" className={LINK} onClick={() => advisor.openLink(link)} data-advisor-tip-link={link.target}>{link.label}</button>;
}

function ProposalAnswers({ answers, trailing }: Readonly<{ answers: readonly (readonly [ScheduleProposalAnswer, string])[]; trailing?: ReactNode }>) {
  const advisor = useAdvisor();
  const state = advisor?.proposal;
  if (!advisor || !state) return null;
  const items: ActionLinkItem[] = [
    ...answers.map(([answer, label]) => ({
      key: answer,
      node: (
        <button type="button" className={LINK} disabled={state.pending !== null} onClick={() => advisor.answer(answer)}>
          {label}
        </button>
      ),
    })),
    ...(trailing ? [{ key: "trailing", node: trailing }] : []),
  ];
  return <ActionLinks items={items} />;
}

/** The italic outcome of an answer; after Change for good it offers Undo (regular text). */
function ProposalOutcome() {
  const advisor = useAdvisor();
  const state = advisor?.proposal;
  if (!advisor || !state?.outcome) return null;
  return (
    <>
      <Outcome>{state.outcome}</Outcome>
      {state.undoable ? (
        <p><button type="button" className={LINK} disabled={state.pending !== null} onClick={() => advisor.answer("undo")}>Undo</button></p>
      ) : null}
    </>
  );
}

/**
 * A question that came from a tip: the tip's sentence, Cadence's question with the value
 * a Yes applies, the three answers and the tip's "Why this?" card.
 */
function TipQuestion({ view }: Readonly<{ view: Extract<ScheduleProposalView, { kind: "proposal" }> }>) {
  const advisor = useAdvisor();
  const [researchOpen, setResearchOpen] = useState(false);
  const tip = view.tip;
  if (!advisor || !tip) return null;
  const answered = !!advisor.proposal?.outcome;
  const why = tip.research ? (
    <button type="button" className={LINK} onClick={() => setResearchOpen((open) => !open)} aria-expanded={researchOpen}>
      {researchOpen ? "Hide research" : "Why this?"}
    </button>
  ) : null;
  return (
    <div className="min-w-0" data-advisor-tip-question={view.proposalId}>
      <p className="break-words text-foreground [overflow-wrap:anywhere]">{tip.text}</p>
      <p className="break-words [overflow-wrap:anywhere]">{view.changeKind === "time" ? view.line : tip.question}</p>
      {answered ? <ProposalOutcome /> : <ProposalAnswers answers={PROPOSAL_ANSWERS} trailing={why} />}
      {researchOpen && tip.research ? <ResearchCard research={tip.research} full /> : null}
    </div>
  );
}

const PROPOSAL_ANSWERS = [["try", "Try for two weeks"], ["for_good", "Change for good"], ["no", "No"]] as const;
const CHECK_IN_ANSWERS = [["keep", "Keep"], ["go_back", "Go back"]] as const;

function Section({ heading, children }: Readonly<{ heading?: string; children: ReactNode }>) {
  return (
    <div className="mt-6 min-w-0 border-t border-line pt-4 text-sm leading-6">
      {heading ? <h3 className="text-xs font-bold text-muted-readable">{heading}</h3> : null}
      {children}
    </div>
  );
}

function BriefSection() {
  const setTarget = useAdvisorBriefTarget();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setTarget?.(ref.current);
    return () => setTarget?.(null);
  }, [setTarget]);
  return <Section heading="Today’s brief"><div ref={ref} data-advisor-brief /></Section>;
}

/**
 * Tapping the horse opens the panel. From 1280px wide it is a 26rem column on the right
 * and the Timeline narrows beside it; below that it fills the window with a 36rem text column.
 */
export function AdvisorPanel() {
  const advisor = useAdvisor();
  if (!advisor?.panelOpen) return null;
  return <AdvisorPanelContent />;
}

function AdvisorPanelContent() {
  const advisor = useAdvisor();
  const [pastTipsOpen, setPastTipsOpen] = useState(false);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const pastTipsButtonRef = useRef<HTMLButtonElement>(null);
  const previousPastTipsOpen = useRef(false);
  const pastCount = advisor?.recent?.length ?? 0;
  const showPastTipsView = pastTipsOpen && pastCount > 0;

  useEffect(() => {
    if (showPastTipsView && !previousPastTipsOpen.current) {
      backButtonRef.current?.focus();
    } else if (!showPastTipsView && previousPastTipsOpen.current) {
      pastTipsButtonRef.current?.focus();
    }
    previousPastTipsOpen.current = showPastTipsView;
  }, [showPastTipsView]);

  if (!advisor) return null;
  const { brief, proposal, tip, recent, chatHref, closePanel } = advisor;
  const view = proposal?.view;
  const showTodayTip = Boolean(tip && !(view?.kind === "proposal" && tip.tip.proposalId && tip.tip.proposalId === view.proposalId));
  const pastTipsButton = pastCount > 0 ? (
    <p className={showTodayTip ? "mt-3" : undefined}>
      <button ref={pastTipsButtonRef} type="button" className={LINK} onClick={() => setPastTipsOpen(true)} data-advisor-past-tips-open>
        See past tips ({pastCount})
      </button>
    </p>
  ) : null;

  return (
    <section aria-label="Advisor" role="dialog" aria-modal={false}
      className="fixed inset-0 z-50 overflow-y-auto bg-background px-5 pb-10 pt-4 xl:inset-y-0 xl:left-auto xl:right-0 xl:w-[26rem] xl:border-l xl:border-line"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (showPastTipsView) setPastTipsOpen(false);
        else closePanel();
      }} data-advisor-panel>
      <div className="mx-auto max-w-xl">
        <div className={showPastTipsView ? "flex items-center justify-between" : "flex justify-end"}>
          {showPastTipsView ? (
            <button ref={backButtonRef} type="button" onClick={() => setPastTipsOpen(false)}
              className="min-h-11 text-left text-muted-readable underline underline-offset-2 hover:text-foreground"
              data-advisor-past-tips-back>
              <span className="text-sm">← Back</span>
            </button>
          ) : null}
          <button type="button" onClick={closePanel} className="min-h-11 min-w-11 text-right text-muted-readable underline underline-offset-2 hover:text-foreground">
            <span className="text-sm">Close</span>
          </button>
        </div>
        {showPastTipsView ? (
          <div data-advisor-past-tips>
            <h2 className="mt-2 text-xl">Past tips</h2>
            <p className="mt-1 text-xs leading-5 text-muted-readable">Tips shown in the last {ADVISOR_RECENT_TIPS.days} days.</p>
            <div className="mt-4 divide-y divide-line border-t border-line text-sm leading-6">
              {recent!.map((earlier) => <PastTip key={earlier.id} tip={earlier} />)}
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center gap-1 text-center">
              <AdvisorHorse size={120} />
              <h2 className="mt-2 text-xl">Advisor</h2>
            </div>
            {brief.kind !== "none" ? <BriefSection /> : null}
            {view && (view.kind === "proposal" || view.kind === "check_in" || view.kind === "notice") ? (
              <Section heading="Needs your answer">
                {view.kind === "proposal" && view.tip ? <TipQuestion view={view} /> : view.kind === "proposal" ? (
                  <>
                    <p>{view.line}</p>
                    {view.reason ? <p className="text-xs leading-5 text-muted-readable">{view.reason}</p> : null}
                    <PairingGuessNote guesses={view.pairing?.guesses} />
                    {proposal?.outcome ? <ProposalOutcome /> : <ProposalAnswers answers={PROPOSAL_ANSWERS} />}
                  </>
                ) : view.kind === "check_in" ? (
                  <>
                    <p>{view.question}</p>
                    {proposal?.outcome ? <Outcome>{proposal.outcome}</Outcome> : <ProposalAnswers answers={CHECK_IN_ANSWERS} />}
                  </>
                ) : <p>{view.text}</p>}
                <ErrorLine text={proposal?.error ?? null} />
              </Section>
            ) : null}
            {/* A tip that carries the question above is shown there, once. */}
            {showTodayTip ? (
              <Section heading="Today’s tip">
                <TipBlock full />
                {pastTipsButton}
              </Section>
            ) : pastTipsButton ? (
              <Section heading="Past tips">{pastTipsButton}</Section>
            ) : null}
            {view?.kind === "trial" ? (
              <Section heading="Trying for two weeks">
                <p>{view.line}</p>
                <p className="text-xs leading-5 text-muted-readable">Check-in on {formatDay(view.checkInDate)}.</p>
              </Section>
            ) : null}
            {brief.kind === "none" && (!view || view.kind === "none" || view.kind === "hold") && !tip && !pastCount ? (
              <Section><p className="text-muted-readable">Nothing from the advisor today.</p></Section>
            ) : null}
            {chatHref ? (
              <Section><a href={chatHref} style={ANCHOR_STYLE}>Chat with the advisor</a></Section>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function PastTip({ tip }: Readonly<{ tip: AdvisorTip }>) {
  const [researchOpen, setResearchOpen] = useState(false);
  const items: ActionLinkItem[] = [
    ...(tip.link ? [{ key: "link", node: <TipLinkButton tip={tip} /> }] : []),
    {
      key: "why",
      node: (
        <button type="button" className={LINK} onClick={() => setResearchOpen((open) => !open)} aria-expanded={researchOpen}>
          {researchOpen ? "Hide research" : "Why this?"}
        </button>
      ),
    },
  ];
  return (
    <div className="min-w-0 py-4 first:pt-4" data-advisor-past-tip={tip.id}>
      <p className="break-words text-foreground [overflow-wrap:anywhere]">{tip.text}</p>
      <p className="mt-1 text-xs leading-5 text-muted-readable">
        {formatDay(tip.localDate)}
        {tip.reaction ? <> · <span className="italic">{TIP_REACTION_OUTCOME[tip.reaction]}</span></> : null}
      </p>
      <ActionLinks items={items} className="mt-1" />
      {researchOpen ? <ResearchCard research={tip.research} full /> : null}
    </div>
  );
}

/** "Tuesday, Nov 17" from a local date, without time zone shifts. */
export function formatDay(localDate: string): string {
  const [year, month, day] = localDate.split("-").map(Number);
  if (!year || !month || !day) return localDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

/** The Timeline column narrows beside the panel from 1280px wide. */
export function useAdvisorPanelPadding(): string {
  return useAdvisor()?.panelOpen ? "xl:pr-[26rem]" : "";
}
