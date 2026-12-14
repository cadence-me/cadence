import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it, vi } from "vitest";

import { LEGAL_PAGES, LegalPageContent } from "../components/settings/LegalContent";
import { TrustAndLegalPanel } from "../components/settings/SettingsPanels";

vi.mock("../lib/marketing-site", () => ({
  MARKETING_SITE_URL: "https://cadence-me.com",
}));

describe("trust and legal UI content", () => {
  it("renders sparse public legal routes without adding product drift language", () => {
    const html = renderToStaticMarkup(<LegalPageContent pageKey="trust" />);

    for (const text of [
      "Data boundaries", "Public source and license", "Limits of verification", "Row Level Security scopes user-owned records",
    ]) expect(html).toContain(text);
    expect(html).toContain(
      "Cadence does not send an export to an AI provider",
    );
    expect(html).toContain("including Calendar timing only after a separate choice");
    expect(html).toContain("Cadence does not use Google user data to train AI models");
    expect(html).not.toContain("does not send exported behavior data to an AI provider");
    expect(html).toContain("under the repository&#x27;s MIT license");
    for (const text of ["Manual truth", "dashboard", "missed status", "expected to stay scoped"]) expect(html).not.toContain(text);
  });

  it("links the legal pages together", () => {
    const html = renderToStaticMarkup(<LegalPageContent pageKey="privacy" />);

    for (const text of [
      'href="/terms"', 'href="/privacy"', 'href="/trust"', 'href="https://cadence-me.com"', "Cadence overview", "delete their account in Settings",
    ]) expect(html).toContain(text);
  });

  it("renders Privacy with processor, retention and separate connector disclosures", () => {
    const html = renderToStaticMarkup(<LegalPageContent pageKey="privacy" />);

    expect(html).toContain("November 25, 2026");
    expect(html).not.toContain("draft");
    expect(html).not.toContain("not legally approved");
    for (const text of [
      "Cadence service providers and purposes", "Microsoft 365", "Privacy, support, and dispute correspondence", "Cadence retention periods",
      "<table", '<th scope="col"', "Vercel Pro runtime logs: 1 day", "Supabase Pro API and database logs: 7 days", "Browser-push payloads",
      "24-hour TTL", "deleted within 30 days after account termination", "Microsoft 365 mailbox retention is configured",
      "privacy@identityscaffolding.com", "California disclosures", "only for people age 18 or older",
    ]) expect(html).toContain(text);
    expect(html).not.toContain("does not send behavior data to an AI provider");
    for (const text of [
      "Optional Daily Brief", "each need a separate Daily Brief choice", "Hevy requires Hevy Pro", "Accounts above 500 workouts",
      "not an atomic snapshot", "Apple does not limit this app-specific password to Calendar", "does not revoke Outlook, iCloud or Hevy access",
      "separate Microsoft consent with Calendars.Read.",
      "Cadence requests only event titles, times, timezone, availability, response, and calendar names",
    ]) expect(html).toContain(text);
    expect(html).not.toContain("Calendars.ReadBasic");
    for (const text of [
      "Local checks do not establish public availability", "retains no production prompt or briefing history",
      "outside the tracking database, exports, synchronization and user-created backups",
    ]) expect(html).toContain(text);
    expect(html).not.toContain("Provider settings and published capabilities were verified");
    expect(html).toContain("Limited Use requirements");
    expect(html).toContain(
      'href="https://developers.google.com/terms/api-services-user-data-policy"',
    );
    expect(html).not.toContain("review of Calendar access is pending");
    expect(html).not.toContain("currently limited to Google OAuth test users");
  });

  it("separates connected-client permissions, retained copies, and Daily Brief consent", () => {
    const privacy = JSON.stringify(LEGAL_PAGES.privacy);
    const terms = JSON.stringify(LEGAL_PAGES.terms);
    for (const copy of [privacy, terms]) {
      for (const text of [
        "Exports and connected AI clients", "Optional Daily Brief", "Calendar data", "never shared through MCP",
      ]) expect(copy).toContain(text);
      expect(copy).not.toContain("does not send behavior data to an AI provider");
    }
    for (const disclosure of [
      "user-authored Behavior locations", "Read access is not limited to records you mention",
      "MCP provides no delete operation", "the AI client controls its per-action confirmation",
      "retrieve copies already received by the client", "Daily Brief consent does not authorize MCP access",
      "up to 12 Notes, the first 280 characters of each", "never reminder content",
      "does not promise zero provider retention",
    ]) expect(privacy).toContain(disclosure);
  });

  it("separates the Timeline and AI features Google Calendar connections and states the AI training limit", () => {
    const calendar = LEGAL_PAGES.privacy.sections.find(({ title }) => title === "Optional Google Calendar");
    const copy = calendar?.paragraphs.join(" ") ?? "";
    for (const disclosure of [
      "Timeline & Travel (using Google's Calendar REST API, calendar-json.googleapis.com)",
      "AI features (Daily Brief & Chat) (using Google's Calendar MCP server, calendarmcp.googleapis.com)",
      "Each requires its own Google consent for the same Google account used to sign in",
      "Daily Brief and Advisor Chat read Google Calendar only through the AI features MCP connection, never through the Timeline & Travel connection",
      "connecting a calendar alone sends nothing to OpenAI",
      "Google Cloud Model Armor (INSPECT_AND_BLOCK, payload logging disabled)",
      "does not use information received from Google APIs to develop, improve, or train generalized artificial intelligence or machine-learning models",
      "daily_calendar_load",
      "capped at 30 days",
      "discarded immediately after the turn",
      "opted-in, activity-gated weekly or monthly longitudinal review",
      "Desktop keeps no event cache for the AI features Google Calendar connection",
      "Each connection has its own Disconnect",
      "atomically deletes its live server credential",
      "The Timeline & Travel connection stays connected",
      "Account deletion attempts revocation for each connection",
      "Limited Use requirements",
    ]) expect(copy).toContain(disclosure);
    const daily = LEGAL_PAGES.privacy.sections.find(({ title }) => title === "Optional Daily Brief")?.paragraphs.join(" ") ?? "";
    for (const text of [
      "Daily Brief and Advisor Chat read Google Calendar only through the AI features MCP connection (calendarmcp.googleapis.com)",
      "deterministic fit or conflict conclusions and free windows to the model", "without sending raw Google Maps durations to the model",
      "derived conversation summaries expire after 30 days",
    ]) expect(daily).toContain(text);
    const processors = LEGAL_PAGES.privacy.sections.find(({ title }) => title === "Processors")?.table?.rows ?? [];
    expect(processors.find(([label]) => label === "Google Cloud Model Armor")?.join(" ")).toContain("payload logging disabled");
    expect(processors.filter(([label]) => label === "OpenAI")).toHaveLength(1);
    const retention = LEGAL_PAGES.privacy.sections.find(({ title }) => title === "Retention")?.table?.rows ?? [];
    expect(retention.find(([label]) => label === "Desktop Google Calendar cache")?.[2]).toContain("for the Timeline connection only");
    expect(retention.find(([label]) => label === "Google Calendar AI derived findings")?.join(" ")).toContain("No more than 30 days");
    expect(retention.find(([label]) => label === "Advisor Chat conversations using Google Calendar")?.join(" ")).toContain("atomically deletes Google-Calendar-touched Chat conversations");
  });

  it("distinguishes validity, physical cleanup, and shared registration retention", () => {
    const privacy = JSON.stringify(LEGAL_PAGES.privacy);
    for (const disclosure of [
      "90-day policy", "24-hour validity", "it does not mean immediate physical deletion",
      "Failed maintenance can extend storage", "no automatic deletion deadline",
      "does not remove a shared client registration", "live account-owned integration records",
    ]) expect(privacy).toContain(disclosure);
    expect(LEGAL_PAGES.privacy.updated).toBe("November 25, 2026");
    expect(LEGAL_PAGES.terms.updated).toBe("October 18, 2026");
    expect(LEGAL_PAGES.trust.updated).toBe("October 24, 2026");
    expect(LEGAL_PAGES.privacy.sections.find(({ title }) => title === "Retention")?.table?.caption)
      .toBe("Cadence retention periods as of November 25, 2026");
  });

  it("discloses backup lifecycle without changing live deletion or ordinary log periods", () => {
    const privacy = LEGAL_PAGES.privacy;
    const retention = privacy.sections.find(({ title }) => title === "Retention");
    const rows = retention?.table?.rows ?? [];
    const approved = "Supabase maintains database backups. Deleted records may remain in backup copies until Supabase removes those copies under its backup lifecycle. Live-record deletion does not immediately erase existing backups.";

    expect(retention?.paragraphs).toContain(approved);
    expect(renderToStaticMarkup(<LegalPageContent pageKey="privacy" />)).toContain(approved);
    for (const name of ["Backups", "Deleted-account backup remnants", "Google Calendar connector records", "Travel place identifiers"]) {
      const row = rows.find(([label]) => label === name);
      expect(row).toBeDefined();
      expect(row?.join(" ")).toContain("backup lifecycle");
      expect(row?.join(" ")).not.toMatch(/(?:7|seven) days/);
    }
    const calendar = privacy.sections.find(({ title }) => title === "Optional Google Calendar");
    expect(calendar?.paragraphs.join(" ")).toContain("sealed credential ciphertext may remain in Supabase backup copies");
    expect(calendar?.paragraphs.join(" ")).not.toContain("no more than seven days");
    expect(rows.find(([label]) => label === "Routine logs")).toEqual([
      "Routine logs", "No more than 7 days",
      "Vercel Pro runtime logs: 1 day; Supabase Pro API and database logs: 7 days",
    ]);
    expect(rows.find(([label]) => label === "Deleted-account live data")).toEqual([
      "Deleted-account live data", "Immediately or within 7 days",
      "Auth deletion and database cascades remove live account data immediately when deletion succeeds",
    ]);
    expect(rows.find(([label]) => label === "Google Calendar connector records")?.[2]).toContain("Disconnect deletes the live credential;");
    expect(rows.find(([label]) => label === "Travel place identifiers")?.[2]).toContain("Turning travel off or deleting the account deletes them;");
  });

  it("renders the approved Terms with the settled legal facts", () => {
    const html = renderToStaticMarkup(<LegalPageContent pageKey="terms" />);

    for (const text of [
      "Identity Scaffolding LLC", "30 N Gould St Ste R, Sheridan, WY 82801", "General-purpose recordkeeping", "Source license and other rights",
    ]) expect(html).toContain(text);
    expect(html).toContain(
      "repository license governs only material within its stated scope",
    );
    expect(html).toContain("New York law governs");
    expect(html).toContain(
      "require neither arbitration nor a waiver of class-action rights",
    );
    expect(html).toContain("greater of 100 US dollars");
    expect(html).not.toContain("draft");
    expect(html).not.toContain("not legally approved");
  });

  it("renders each public account-information destination from Settings", () => {
    const html = renderToStaticMarkup(<TrustAndLegalPanel />);

    for (const text of ['href="/trust"', 'href="/privacy"', 'href="/terms"']) expect(html).toContain(text);
  });
});
