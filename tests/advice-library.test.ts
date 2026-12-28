import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import document from "@/packages/core/src/data/advice-library.json";
import referenceDocument from "@/packages/core/src/data/briefing-references.json";
import { ADVICE_CARDS, ADVICE_SOURCES, adviceSourceFor, fillQuipSeed, parseAdviceLibrary, quipSeedsFor } from "@cadence/core/services/advice-library";
import { BRIEFING_REFERENCES, BRIEFING_REFERENCE_VERSION, parseBriefingReferenceCatalog, selectBriefingReferences } from "@cadence/core/services/briefing-references";
import { ADVICE_SIGNAL_FACTS, ADVICE_SIGNAL_KINDS_V1, ADVICE_SIGNAL_KINDS_V2, type AdviceAccountFacts, type AdviceCard, type AdviceSignalInput } from "@cadence/core/types/advice-cards";
import { matchAdviceCards } from "@cadence/core/resolvers/advice-matcher.resolver";
import { advisorTipLink } from "@cadence/core/types/advisor-tips";
import type { TipHistory, TipToWrite } from "@/lib/db/advisor-tips.repo";
import { chooseTipMatches, visitAdvisorTips, withOffers, type TipSetup, type TipVisitPort } from "@/lib/services/advisor-tips-job.service";
import { advisorLinkAction, behaviorEditHref, parseBehaviorEditTarget } from "@/lib/ui/advisor";
import { searchAdviceCards } from "@/lib/services/chat/chat-advice";

// Advisor plan Phase 4, workstream 4A: the card schema, its validator and the shipped content.

const SOURCE = { id: "src-a", citation: "Author A (2020). Title.", url: "https://doi.org/10.1000/abc", doi: "10.1000/abc", year: 2020, kind: "meta_analysis", checked_at: "2026-11-19" };
const CARD = {
  id: "card-a", revision: 1, status: "draft",
  advice: "Plan the cue.", action: "Add a place.", limitation: "Not for everyone.",
  applies_when: [{ signal: "completion_drop", scope: "behavior", facts: [{ fact: "drop", op: "gte", value: 0.3 }] }],
  does_not_apply_when: [],
  evidence: { source_id: "src-a", kind: "meta_analysis", strength: "moderate", claim: "It helped.", quote: "It helped a lot.", locator: "Abstract" },
  quip_seeds: ["{behavior} went from {baseline_rate_pct} to {recent_rate_pct}.", "Another line."],
  audience: "any_account", offer: null, reviewed_at: null, reviewer: null,
};
const lib = (cards: unknown[], sources: unknown[] = [SOURCE]) => ({ version: "t", sources, cards });

describe("parseAdviceLibrary", () => {
  it("accepts a well-formed card and the briefing references as sources", () => {
    expect(parseAdviceLibrary(lib([CARD])).cards[0]!.id).toBe("card-a");
    const onReference = { ...CARD, evidence: { ...CARD.evidence, source_id: BRIEFING_REFERENCES[0]!.id, kind: "guidance" } };
    expect(parseAdviceLibrary(lib([onReference])).cards).toHaveLength(1);
  });

  it.each([
    ["unknown key", { prompt: "x" }, "keys must be"],
    ["active without review", { status: "active" }, "active without a review"],
    ["unknown signal", { applies_when: [{ signal: "mood", scope: "behavior", facts: [] }] }, "applies_when[0].signal"],
    ["unknown fact", { applies_when: [{ signal: "completion_drop", scope: "behavior", facts: [{ fact: "title", op: "eq", value: "x" }] }] }, "not a completion_drop fact"],
    ["empty rules", { applies_when: [] }, "non-empty list"],
    ["account fact on Behavior scope", { applies_when: [{ signal: "account", scope: "behavior", facts: [] }] }, "must be \"account\""],
    ["number op with text", { applies_when: [{ signal: "completion_drop", scope: "behavior", facts: [{ fact: "drop", op: "gt", value: "x" }] }] }, "must be a number"],
    ["one seed", { quip_seeds: ["Only one."] }, "2 to 3"],
    ["seed fact not carried", { quip_seeds: ["{late_share}.", "Two."] }, "uses {late_share}"],
    ["behavior seed on account rule", { applies_when: [{ signal: "account", scope: "account", facts: [] }], quip_seeds: ["{behavior}.", "Two."] }, "uses {behavior}"],
    ["unknown source", { evidence: { ...CARD.evidence, source_id: "nope" } }, "not a known source"],
    ["kind differs from source", { evidence: { ...CARD.evidence, kind: "randomized_trial" } }, "must match its source"],
    ["product rule on research", { evidence: { ...CARD.evidence, strength: "product_rule" } }, "product_rule"],
    ["advice without full stop", { advice: "Plan the cue" }, "full stop"],
    ["bad review date", { reviewed_at: "2026-02-30" }, "real date"],
    ["no Behavior line for a Behavior rule", { quip_seeds: ["{recent_completed}.", "Two."] }, "starts from {behavior}"],
    ["no account line for an either rule", { applies_when: [{ signal: "completion_drop", scope: "either", facts: [] }], quip_seeds: ["{behavior}.", "{behavior} two."] }, "without {behavior}"],
    ["duration on a count", { quip_seeds: ["{recent_completed_duration}.", "Two."] }, "have a duration"],
  ])("rejects %s", (_, change, message) => {
    expect(() => parseAdviceLibrary(lib([{ ...CARD, ...change }]))).toThrow(message);
  });

  it("rejects duplicate ids and bad sources", () => {
    expect(() => parseAdviceLibrary(lib([CARD, CARD]))).toThrow("not unique");
    expect(() => parseAdviceLibrary(lib([], [SOURCE, SOURCE]))).toThrow("not unique");
    expect(() => parseAdviceLibrary(lib([], [{ ...SOURCE, url: "https://example.com" }]))).toThrow("DOI link");
    expect(() => parseAdviceLibrary(lib([], [{ ...SOURCE, doi: "abc", url: "https://doi.org/abc" }]))).toThrow("not a DOI");
    expect(() => parseAdviceLibrary(lib([], [{ ...SOURCE, url: "http://x.org", doi: null }]))).toThrow("https");
    expect(() => parseAdviceLibrary(lib([], [{ ...SOURCE, id: BRIEFING_REFERENCES[0]!.id }]))).toThrow("not unique");
  });
});

describe("quipSeedsFor", () => {
  it("names the Behavior for a Behavior signal and never for an account-wide one", () => {
    const card = parseAdviceLibrary(lib([{ ...CARD, applies_when: [{ signal: "completion_drop", scope: "either", facts: [] }] }])).cards[0]!;
    expect(quipSeedsFor(card, "b-gym")).toEqual([CARD.quip_seeds[0]]);
    expect(quipSeedsFor(card, null)).toEqual([CARD.quip_seeds[1]]);
  });

  it("leaves every shipped match at least one line", () => {
    for (const card of ADVICE_CARDS) {
      for (const rule of card.applies_when) {
        if (rule.scope !== "account") expect(quipSeedsFor(card, "b-1"), card.id).not.toEqual([]);
        if (rule.scope !== "behavior") expect(quipSeedsFor(card, null), card.id).not.toEqual([]);
      }
    }
  });
});

describe("fillQuipSeed", () => {
  it("fills Behavior titles, counts, percents, weekdays and hours", () => {
    expect(fillQuipSeed("{behavior}: {recent_completed} of {recent_resolved}, {recent_rate_pct}.", { behavior: "Gym", facts: { recent_completed: 3, recent_resolved: 8, recent_rate: 0.375 } }))
      .toBe("Gym: 3 of 8, 38%.");
    expect(fillQuipSeed("{weekday_name} at {hour_label} and {hour_label}.", { facts: { weekday: 2, hour: 0 } })).toBe("Tuesday at 12 AM and 12 AM.");
    expect(fillQuipSeed("{hour_label}.", { facts: { hour: 13 } })).toBe("1 PM.");
  });

  it("agrees counted nouns with one and many", () => {
    expect(fillQuipSeed("{n|item has|items have} no place.", { facts: { n: 1 } })).toBe("1 item has no place.");
    expect(fillQuipSeed("{n|item has|items have} no place.", { facts: { n: 3 } })).toBe("3 items have no place.");
    expect(fillQuipSeed("{n|item|items}.", { facts: { n: "3" } })).toBeNull();
  });

  it("reads clock times and durations the way people say them", () => {
    expect(fillQuipSeed("{mark_time_clock}", { facts: { mark_time: "21:46" } })).toBe("9:46 PM");
    expect(fillQuipSeed("{mark_time_clock}", { facts: { mark_time: "00:05" } })).toBe("12:05 AM");
    expect(fillQuipSeed("{mark_time_clock}", { facts: { mark_time: "9pm" } })).toBeNull();
    expect(fillQuipSeed("{lag_hours_duration}", { facts: { lag_hours: 0.8 } })).toBe("about 50 minutes");
    expect(fillQuipSeed("{lag_hours_duration}", { facts: { lag_hours: 5.2 } })).toBe("about 5 hours");
    expect(fillQuipSeed("{lag_hours_duration}", { facts: { lag_hours: 60 } })).toBe("about 3 days");
    expect(fillQuipSeed("{after_minutes_duration}", { facts: { after_minutes: 1 } })).toBe("about 1 minute");
    expect(fillQuipSeed("{after_minutes_duration}", { facts: { after_minutes: 0.2 } })).toBe("under a minute");
  });

  it("names the paired Behavior only when the caller passes its title", () => {
    expect(fillQuipSeed("{behavior} and {other_behavior}.", { behavior: "Gym", otherBehavior: "Reading", facts: {} })).toBe("Gym and Reading.");
    expect(fillQuipSeed("{behavior} and {other_behavior}.", { behavior: "Gym", facts: {} })).toBeNull();
  });

  it("returns null instead of a half-filled line", () => {
    expect(fillQuipSeed("{behavior} {x}.", { facts: { x: 1 } })).toBeNull();
    expect(fillQuipSeed("{x}.", { behavior: "Gym", facts: {} })).toBeNull();
    expect(fillQuipSeed("{weekday_name}.", { facts: { weekday: 9 } })).toBeNull();
    expect(fillQuipSeed("{rate_pct}.", { facts: { rate: "high" } })).toBeNull();
  });
});

describe("shipped advice library", () => {
  it("parses", () => {
    expect(parseAdviceLibrary(document).cards).toEqual(ADVICE_CARDS);
  });

  it("gives every source a DOI or a working https link, and every card a source", () => {
    for (const source of ADVICE_SOURCES) expect(source.url).toMatch(/^https:\/\//);
    for (const card of ADVICE_CARDS) expect(adviceSourceFor(card)).not.toBeNull();
  });

  // Signals with no card on purpose (Emi's card review, Nov 20): the research found did not fit
  // the pattern the signal measures, so these signals produce no tip until a fitting card exists.
  const NO_CARD_YET = ["done_together", "completion_time_shift", "brief_answers", "late_marking", "marking_time", "time_of_day_gap", "timing_mode_gap", "day_shape", "reminder_response"];

  it("covers every other signal and serves new accounts once content is in", () => {
    if (ADVICE_CARDS.length === 0) return;
    const covered = new Set(ADVICE_CARDS.filter((card) => card.status !== "withdrawn").flatMap((card) => card.applies_when.map((rule) => rule.signal)));
    for (const kind of [...ADVICE_SIGNAL_KINDS_V1, ...ADVICE_SIGNAL_KINDS_V2]) {
      if (NO_CARD_YET.includes(kind)) expect(covered, kind).not.toContain(kind);
      else expect(covered, kind).toContain(kind);
    }
    expect(ADVICE_CARDS.filter((card) => card.applies_when.some((rule) => rule.signal === "account")).length).toBeGreaterThanOrEqual(5);
  });

  it("uses Cadence's domain terms in every line a person reads", () => {
    for (const card of ADVICE_CARDS) {
      for (const text of [card.advice, card.action, ...card.quip_seeds]) {
        expect(text.replace(/\{[a-z0-9_]+/g, "{"), card.id).not.toMatch(/\bitems?\b|\bmiss(es|ed)?\b|\bunmarked\b/i);
      }
    }
  });
});

describe("shipped quip seeds", () => {
  // One plausible value per fact name, so every seed of every card can be filled.
  const SAMPLE: Record<string, unknown> = {
    weekday: 2, hour: 7, part_of_day: "evening", direction: "later", median_target_time: "18:30", median_mark_time: "21:10",
    pattern: "clustered", weaker_mode: "range", other_behavior_id: "b-2", recovered: true, last_moved_date: "2026-11-18",
    basis: "confirmed",
  };
  const valueFor = (name: string) => SAMPLE[name] ?? (/(rate|share|gap|drop|change)$/.test(name) ? 0.42 : 3);

  it("fill completely from the facts their rules carry, with no leftover braces", () => {
    for (const card of ADVICE_CARDS) {
      const facts = Object.fromEntries(
        card.applies_when.flatMap((rule) => [...(ADVICE_SIGNAL_FACTS[rule.signal] ?? []), "window_days"]).map((name) => [name, valueFor(name)]),
      );
      for (const seed of card.quip_seeds) {
        const line = fillQuipSeed(seed, { behavior: "Gym", otherBehavior: "Reading", facts });
        expect(line, `${card.id}: ${seed}`).not.toBeNull();
        expect(line).not.toMatch(/[{}]/);
      }
    }
  });

  it("leave every rule at least one line it can fill on its own", () => {
    for (const card of ADVICE_CARDS) {
      for (const rule of card.applies_when) {
        const facts = Object.fromEntries([...(ADVICE_SIGNAL_FACTS[rule.signal] ?? []), "window_days"].map((name) => [name, valueFor(name)]));
        const lines = card.quip_seeds.map((seed) => fillQuipSeed(seed, { behavior: "Gym", facts })).filter((line) => line !== null);
        expect(lines.length, `${card.id} / ${rule.signal}`).toBeGreaterThan(0);
      }
    }
  });

  it("read correctly when every count is 1", () => {
    for (const card of ADVICE_CARDS) {
      const facts = Object.fromEntries(
        card.applies_when.flatMap((rule) => [...(ADVICE_SIGNAL_FACTS[rule.signal] ?? []), "window_days"])
          .map((name) => [name, typeof SAMPLE[name] === "string" || /(rate|share|gap|drop|change)$/.test(name) ? valueFor(name) : 1]),
      );
      for (const seed of card.quip_seeds) {
        const line = fillQuipSeed(seed, { behavior: "Gym", otherBehavior: "Reading", facts });
        expect(line, `${card.id}: ${seed}`).not.toMatch(/\b1 (items|Behaviors|new Behaviors|past Occurrences|days|weeks|marks|minutes|sessions|routines|new routines)\b|\b1 of your 1 items\b/);
      }
    }
  });

  it("keep praise and pep talk out of the seeds", () => {
    for (const card of ADVICE_CARDS) {
      for (const seed of card.quip_seeds) expect(seed, card.id).not.toMatch(/\b(great|awesome|amazing|well done|keep it up|proud|crush|you got this)\b|!/i);
    }
  });
});

describe("card offers (one-tap changes)", () => {
  const moved = { ...CARD, applies_when: [{ signal: "repeated_move", scope: "behavior", facts: [] }], quip_seeds: ["{behavior} moved.", "Moved again."] };
  const shifted = { ...CARD, applies_when: [{ signal: "completion_time_shift", scope: "behavior", facts: [] }], quip_seeds: ["{behavior} finished early.", "Finished early again."] };

  it("accepts a set-time offer only on Behavior-scoped repeated-move or completion-time-shift cards, with seeds that do not ask", () => {
    expect(parseAdviceLibrary(lib([{ ...moved, offer: { kind: "set_time" } }])).cards[0]!.offer).toEqual({ kind: "set_time" });
    expect(parseAdviceLibrary(lib([{ ...shifted, offer: { kind: "set_time" } }])).cards[0]!.offer).toEqual({ kind: "set_time" });
    expect(() => parseAdviceLibrary(lib([{ ...CARD, offer: { kind: "set_time" } }]))).toThrow("repeated_move");
    expect(() => parseAdviceLibrary(lib([{ ...moved, offer: { kind: "set_length" } }]))).toThrow("session_length");
    expect(() => parseAdviceLibrary(lib([{ ...moved, quip_seeds: ["{behavior} moved. Move it?", "Moved again."], offer: { kind: "set_time" } }]))).toThrow("must not ask");
  });

  it("accepts an open link to a known target only", () => {
    expect(parseAdviceLibrary(lib([{ ...CARD, offer: { kind: "open", target: "length" } }])).cards[0]!.offer).toEqual({ kind: "open", target: "length" });
    expect(() => parseAdviceLibrary(lib([{ ...CARD, offer: { kind: "open", target: "settings" } }]))).toThrow();
    expect(() => parseAdviceLibrary(lib([{ ...CARD, offer: undefined }]))).toThrow();
  });

  it("the shipped offer cards carry no question in their seeds", () => {
    for (const card of ADVICE_CARDS.filter((entry) => entry.offer?.kind === "set_time" || entry.offer?.kind === "set_length")) {
      expect(card.quip_seeds.some((seed) => seed.includes("?")), card.id).toBe(false);
      expect(card.revision, card.id).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("briefing references", () => {
  it("uses the editable reference document and rejects ambiguous or malformed catalog edits", () => {
    expect(parseBriefingReferenceCatalog(referenceDocument)).toEqual({ version: BRIEFING_REFERENCE_VERSION, references: BRIEFING_REFERENCES });
    const source = referenceDocument.references[0];
    for (const change of [{ kind: "proof" }, { status: "published" }, { reviewedAt: "2026-02-30" },
      { url: "javascript:alert(1)" }, { revision: "" }, { limitations: "" }, { prompt: "unrecognized field" }]) {
      expect(() => parseBriefingReferenceCatalog({ ...referenceDocument, references: [{ ...source, ...change }] })).toThrow("invalid_reference_catalog");
    }
    expect(() => parseBriefingReferenceCatalog({ ...referenceDocument, references: [source, source] })).toThrow("invalid_reference_catalog");
    expect(() => parseBriefingReferenceCatalog({ ...referenceDocument, version: "" })).toThrow("invalid_reference_catalog");
    expect(() => parseBriefingReferenceCatalog({ ...referenceDocument, references: null })).toThrow("invalid_reference_catalog");
  });

  it("bounds curated references and reports missing, withdrawn, unsuitable and oversized sources", () => {
    const source = BRIEFING_REFERENCES[0];
    expect(selectBriefingReferences([]).included).toEqual([]);
    expect(selectBriefingReferences([source.id]).included).toEqual([source]);
    expect(selectBriefingReferences(["missing"]).omissions[0].reason).toBe("missing");
    for (const [change, reason] of [[{status: "withdrawn"}, "withdrawn"], [{url: "javascript:alert(1)"}, "unsuitable"], [{summary: "x".repeat(8193)}, "byte_limit"]] as const) {
      expect(selectBriefingReferences([source.id], [{...source, ...change}]).omissions[0].reason).toBe(reason);
    }
    expect(() => selectBriefingReferences(["1", "2", "3", "4", "5"])).toThrow();
    expect(() => selectBriefingReferences([source.id, source.id])).toThrow();
  });
});

// Advisor plan Phase 5 (5A): chat's search_advice reads only reviewed cards.
describe("search_advice", () => {
  const reviewed = (card: AdviceCard): AdviceCard => ({ ...card, status: "active", reviewer: "owner", reviewed_at: "2026-11-20T00:00:00Z" });
  // Any library card works: the query is its own advice sentence.
  const plan = ADVICE_CARDS[0];
  const query = plan.advice;

  it("finds a reviewed card by its words and returns its finding and source", () => {
    const result = searchAdviceCards(query, [reviewed(plan)]);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ id: plan.id, advice: plan.advice, finding: plan.evidence.claim, action: plan.action });
    expect(result.note).toBeUndefined();
  });

  it("never returns a card the owner has not reviewed", () => {
    expect(searchAdviceCards(query, [{ ...plan, status: "draft", reviewer: null, reviewed_at: null }]).cards).toEqual([]);
    expect(searchAdviceCards(query, [{ ...reviewed(plan), status: "withdrawn" }]).cards).toEqual([]);
  });

  it("says there is no research when nothing matches", () => {
    const result = searchAdviceCards("intermittent fasting ketones", ADVICE_CARDS.map(reviewed));
    expect(result.cards).toEqual([]);
    expect(result.note).toMatch(/no research/);
    expect(searchAdviceCards("the and", ADVICE_CARDS.map(reviewed)).cards).toEqual([]);
  });

  it("returns at most three cards, best match first", () => {
    const result = searchAdviceCards(ADVICE_CARDS.slice(0, 4).map((card) => card.advice).join(" "), ADVICE_CARDS.map(reviewed));
    expect(result.cards.length).toBeLessThanOrEqual(3);
    expect(result.cards.length).toBeGreaterThan(0);
  });
});

// Ticket 385 (D37): the alongside advice card was reviewed and activated by the owner
// (2026-11-28), with migration 20261126240000 allowing link_target 'alongside'.

const CARD_ID = "do-it-during-something-else";
const TODAY = "2026-11-25";
const shipped = ADVICE_CARDS.find((card) => card.id === CARD_ID)!;
const draftCopy: AdviceCard = { ...shipped, status: "draft", reviewer: null, reviewed_at: null };

const ACCOUNT: AdviceAccountFacts = {
  account_age_days: 60, active_behaviors: 2, behaviors_with_window: 0, behaviors_with_set_time: 2,
  behaviors_without_length: 0, behaviors_without_place: 0, morning_items: 2, afternoon_items: 0, evening_items: 0,
  max_items_same_hour: 1, behaviors_created_last_14_days: 0,
};

// The rows coach-signals version 4 writes (coach-signals-v2.resolver.ts, setupGaps).
const OPEN: AdviceSignalInput = { id: "11", kind: "setup_gaps", behaviorId: "b-stretch", facts: { missing_length: false, missing_place: false, alongside_unanswered: true } };
const ANSWERED: AdviceSignalInput = { id: "12", kind: "setup_gaps", behaviorId: "b-gym", facts: { missing_length: true, missing_place: false, alongside_unanswered: false } };
const VERSION_3: AdviceSignalInput = { id: "13", kind: "setup_gaps", behaviorId: "b-read", facts: { missing_length: true, missing_place: true } };
const ACCOUNT_ROW: AdviceSignalInput = { id: "14", kind: "setup_gaps", behaviorId: null, facts: { active_behaviors: 3, without_length: 0, without_place: 0, without_alongside_answer: 1 } };

const SETUP: TipSetup = {
  behaviors: [
    { id: "b-gym", createdAt: "2026-08-01T10:00:00Z", timezone: "UTC", active: true, hasLength: true, hasPlace: true, alongsideQuestionOpen: false },
    { id: "b-stretch", createdAt: "2026-08-01T10:00:00Z", timezone: "UTC", active: true, hasLength: true, hasPlace: true, alongsideQuestionOpen: true },
  ],
  occurrences: [],
  titles: new Map([["b-gym", "Gym"], ["b-stretch", "Stretch"]]),
};
const NO_HISTORY: TipHistory = { tips: [], suppressedCardIds: [] };
const SETTING = { model: "openai/gpt-5.6-luna", reasoning: "low", maxOutputTokens: 1000, timeoutMs: 20_000 } as const;

/** A tip run with no model budget, so the cards' own lines are written. */
function tipPort(): { port: TipVisitPort; written: TipToWrite[] } {
  const written: TipToWrite[] = [];
  const port: TipVisitPort = {
    startRun: async () => ({ runId: "run-1", localDate: TODAY }),
    settings: async () => ({ tipsOn: true, notesAllowed: false, reminderHistoryAllowed: true }),
    signals: async () => [OPEN, ACCOUNT_ROW],
    setup: async () => SETUP,
    history: async () => NO_HISTORY,
    notes: async () => [],
    reserve: async () => ({ allowed: false }),
    settle: async () => undefined,
    generate: async () => ({ tips: [] }),
    async write(_runId, tips) { written.push(...tips); return tips.length; },
    storeContent: async () => undefined,
    finishRun: async () => undefined,
  };
  return { port, written };
}

describe("the alongside advice card as shipped", () => {
  it("is an active, owner-reviewed card", () => {
    expect(parseAdviceLibrary(document).cards.find((card) => card.id === CARD_ID)).toEqual(shipped);
    expect(shipped).toMatchObject({ status: "active", reviewer: "Emi", reviewed_at: "2026-11-28", revision: 1, audience: "any_account" });
    expect(shipped.offer).toEqual({ kind: "open", target: "alongside" });
    expect(shipped.applies_when).toEqual([{ signal: "setup_gaps", scope: "behavior", facts: [{ fact: "alongside_unanswered", op: "eq", value: true }] }]);
  });

  it("rests on Milkman, Minson and Volpp (2014) with the ticket's quote, word for word", () => {
    const source = ADVICE_SOURCES.find((entry) => entry.id === shipped.evidence.source_id)!;
    expect(source).toMatchObject({ doi: "10.1287/mnsc.2013.1784", url: "https://doi.org/10.1287/mnsc.2013.1784", year: 2014, kind: "randomized_trial" });
    expect(shipped.evidence).toMatchObject({ kind: "randomized_trial", strength: "limited", locator: "Abstract" });
    const ticket = fs.readFileSync(path.resolve(__dirname, "../docs/TICKETS.md"), "utf8");
    const section = ticket.slice(ticket.indexOf("## Ticket 385:"), ticket.indexOf("## Ticket 386:"));
    expect(section).toContain(`verbatim: "${shipped.evidence.quote}"`);
  });

  it("cannot be marked active without a reviewer and a review date", () => {
    const raw = structuredClone(document) as { cards: Record<string, unknown>[] };
    const card = raw.cards.find((entry) => entry.id === CARD_ID)!;
    card.status = "active";
    card.reviewer = null;
    card.reviewed_at = null;
    expect(() => parseAdviceLibrary(raw)).toThrow(`card ${CARD_ID} is active without a review`);
  });

  it("never matches when marked as a draft", () => {
    const matches = matchAdviceCards({ cards: [draftCopy], signals: [OPEN, ACCOUNT_ROW], account: ACCOUNT, today: TODAY });
    expect(matches.map((match) => match.card.id)).not.toContain(CARD_ID);
  });

  it("produces a tip row with link_target 'alongside' when active, and none when draft", async () => {
    const activeRun = tipPort();
    await visitAdvisorTips(activeRun.port, { setting: SETTING, maxPerDay: 3 });
    expect(activeRun.written.find((tip) => tip.cardId === CARD_ID)).toMatchObject({ behaviorId: "b-stretch", linkTarget: "alongside", linkBehaviorId: "b-stretch" });

    const draftRun = tipPort();
    await visitAdvisorTips(draftRun.port, { setting: SETTING, maxPerDay: 3, cards: ADVICE_CARDS.map((card) => card.id === CARD_ID ? draftCopy : card) });
    expect(draftRun.written.map((tip) => tip.cardId)).not.toContain(CARD_ID);
    expect(draftRun.written.map((tip) => tip.linkTarget)).not.toContain("alongside");
  });
});

describe("the alongside advice card matching and linking", () => {
  it("matches only a Behavior whose alongside question is open", () => {
    const matches = matchAdviceCards({ cards: [shipped], signals: [OPEN, ANSWERED, VERSION_3, ACCOUNT_ROW], account: ACCOUNT, today: TODAY });
    expect(matches.map((match) => [match.card.id, match.behaviorId])).toEqual([[CARD_ID, "b-stretch"]]);
    expect(matches[0]!.factIds).toEqual(["setup_gaps:b-stretch:alongside_unanswered"]);
    expect(matchAdviceCards({ cards: [shipped], signals: [ANSWERED, VERSION_3, ACCOUNT_ROW], account: ACCOUNT, today: TODAY })).toEqual([]);
  });

  it("fills its lines with the Behavior's title", () => {
    for (const seed of quipSeedsFor(shipped, "b-stretch")) {
      expect(fillQuipSeed(seed, { behavior: "Stretch", facts: OPEN.facts })).toMatch(/^.*Stretch.*\.$/);
    }
  });

  it("links to the Behavior's alongside control", async () => {
    const { chosen } = chooseTipMatches({ localDate: TODAY, signals: [OPEN], setup: SETUP, history: NO_HISTORY, cards: [shipped], statuses: ["active"], maxPerDay: 3 });
    const tip: TipToWrite = { text: "A line.", cardId: CARD_ID, cardRevision: 1, behaviorId: "b-stretch", factIds: [], factValues: {}, source: "seed" };
    const [withLink] = await withOffers({}, { runId: "r", localDate: TODAY, tips: [tip], matches: chosen, setup: SETUP, cards: [shipped] });
    expect(withLink).toMatchObject({ proposalId: null, linkTarget: "alongside", linkBehaviorId: "b-stretch" });
    // An account-wide tip with this target picks the Behavior whose question is open.
    const [accountWide] = await withOffers({}, { runId: "r", localDate: TODAY, tips: [{ ...tip, behaviorId: null }], matches: [], setup: SETUP, cards: [shipped] });
    expect(accountWide).toMatchObject({ linkTarget: "alongside", linkBehaviorId: "b-stretch" });

    const link = advisorTipLink("alongside", "0e385000-0000-4000-8000-000000000010");
    const action = advisorLinkAction(link);
    expect(action).toEqual({ kind: "behavior", target: { behaviorId: "0e385000-0000-4000-8000-000000000010", field: "alongside" } });
    const href = behaviorEditHref(action.kind === "behavior" ? action.target : null);
    expect(href).toBe("/behaviors?edit=0e385000-0000-4000-8000-000000000010&field=alongside");
    expect(parseBehaviorEditTarget("0e385000-0000-4000-8000-000000000010", "alongside")).toEqual({ behaviorId: "0e385000-0000-4000-8000-000000000010", field: "alongside" });
  });
});
