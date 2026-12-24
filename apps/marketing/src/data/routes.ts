import { developerPages } from "./developers";
import { buildFaqMarkdown } from "./faq";
import { aiDisclosure, contactChannels, macRequirement, priceStatement, siteConfig } from "./site";
import { exportFormats, statusDefinitions } from "./vocabulary";

export type MarketingRoute = {
  routeId: string;
  path: `/${string}` | "/";
  markdownPath: `/${string}.md`;
  type:
    | "landing"
    | "product"
    | "standard"
    | "documentation"
    | "example"
    | "about"
    | "faq";
  title: string;
  navLabel: string;
  description: string;
  lastModified: string;
  includeInSitemap: boolean;
  includeInLlms: boolean;
  includeInMarkdownMirror: boolean;
  markdown: string;
  sourcePath?: string;
};

export const marketingRoutes = [
  {
    routeId: "home",
    path: "/",
    markdownPath: "/index.md",
    type: "landing",
    title: "Cadence",
    navLabel: "Home",
    description:
      "Cadence is a behavioral remodeling assistant. It puts your recurring behaviors and your calendar on one timeline, records what you did, and makes that record available to the AI you already use.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: `# Cadence

Most of a day repeats. Cadence is a behavioral remodeling assistant: it puts your recurring behaviors and your calendar on one timeline, records what you did, and makes that record available to the AI you already use. ${priceStatement}

## The repeating part of a day leaves no record

A calendar shows meetings and appointments, not what you repeat around them. A checklist keeps a tick and loses the day around it, and it cannot tell skipped from not yet decided. A reminder fires, gets dismissed and writes nothing down.

## Written for a situation, not a status

- You already work with an AI agent, and you have more recurring commitments than attention to track them.
- You fit your own practice around school runs, meetings and the rest of a family calendar.
- You train to a plan in Hevy and want the workout to record itself.
- You follow a protocol, or track yourself, and want a dependable daily record inside your own scheme.
- You keep a private daily record of what you did, and it should stay yours.

## Plan the day on one screen

Define a Behavior with a title and a Schedule: daily, every N days, weekly, or monthly, at exact times or time ranges. Categories, descriptions, steps and reminders are optional. Each Schedule produces Occurrences on a today-first Timeline, beside calendar events and leave times. Google, Outlook and iCloud Calendar connect read-only.

Some of the day can happen at once. Mark a Behavior as alongside, and Cadence plans it during something else at the same place, instead of giving it a slot of its own. Alongside items never overlap travel or something happening elsewhere.

## Record what happened, with little effort

${statusDefinitions.completed} ${statusDefinitions.notCompleted} ${statusDefinitions.unresolved} Prior-day Unresolved Occurrences collect in Needs decision until you decide them. Every decision writes an append-only status event. A workout recorded in Hevy can complete a linked Behavior (Hevy Pro, turned on per Behavior).

## Adherence, defined

Adherence is the share of decided Occurrences marked Completed, over the last 7, 30 or 90 days. Unresolved Occurrences are left out of the calculation. Cadence measures adherence. It does not promise to raise it. There are no badges, points or scores. When you rename a Behavior or revise its description, earlier records keep what the Behavior meant at the time.

## A record worth reasoning about

The record holds what a calendar and a checklist do not: each Behavior beside the day's calendar and leave times, an explicit decision for every Occurrence with Unresolved kept apart, adherence with a stated definition, and completions taken from recorded activity.

- Daily Brief plans today from the record and can move an Unresolved Occurrence to a later time today when you say yes.
- Chat answers questions about the record and changes it in plain words. The advisor gives short advice counted from your own record.
- Claude, ChatGPT and other AI clients connect to Cadence by URL through MCP and work with the same record on your own AI plan.

Every change waits for your yes. ${aiDisclosure}

## Yours to keep, and to check

Export the complete record as ${exportFormats.join(", ")}. The BehaviorLog bundle keeps definitions, Schedules, Occurrences, every decision and its history, notes and optional timing in plain files. The source is public on GitHub, and the Trust page reports the current results of Cadence's public checks.

## Begin with one Behavior

Cadence runs in the browser and on the Mac. Cadence for Mac keeps working offline. ${macRequirement}

## Read First

- Use Cadence to plan and record recurring behaviors one account at a time.
- Use BehaviorLog when a behavior history needs to move between tools without losing local dates, timezones, or explicit status history.
- Status values are unresolved, completed, and not_completed.
- Needs decision is a derived Cadence UI group, not a stored BehaviorLog status.
`,
  },
  {
    routeId: "faq",
    path: "/faq",
    markdownPath: "/faq.md",
    type: "faq",
    title: "Frequently Asked Questions",
    navLabel: "FAQ",
    description:
      "Detailed answers about Cadence's recording model, context and history, review and analysis, privacy, and portability.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: buildFaqMarkdown(),
  },
  {
    routeId: "examples",
    path: "/examples",
    markdownPath: "/examples.md",
    type: "example",
    title: "Example BehaviorLog Bundle",
    navLabel: "Examples",
    description:
      "Download a sanitized Cadence-generated BehaviorLog-style example bundle and inspect the files agents should read first.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: `# Example BehaviorLog Bundle

The example bundle is generated from demo behavior data and is intended for format inspection, tests, and agent workflows. It contains no real account or reminder-provider data.

## Included Concepts

- Behavior records.
- Calendar-simple schedules.
- Occurrences with local_date, timezone, and current status.
- Status event history.
- A short AGENTS.md file that tells coding agents how to inspect the bundle.

Download path: ${siteConfig.exampleBundlePath}
`,
  },
  {
    routeId: "docs",
    path: "/docs",
    markdownPath: "/docs.md",
    type: "documentation",
    title: "Cadence Docs",
    navLabel: "Docs",
    description:
      "Technical entry points for Cadence, BehaviorLog bundles, machine-readable mirrors, and future docs structure.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: `# Cadence Docs

This route is optimized for coding agents, retrieval tools, and developers evaluating Cadence exports. Prefer the Markdown mirrors and route manifest when context budget matters.

## Machine Files

- ${siteConfig.trustUrl} is the canonical human Trust page.
- ${siteConfig.trustEvidenceUrl} is the normalized current Trust evidence route.
- /llms.txt is the curated agent index.
- /llms-full.txt contains scoped page text for this small marketing site.
- /data/route-manifest.json is the source route manifest exposed as JSON.
- /faq.md, /examples.md, /docs.md, /about.md, and /index.md are clean Markdown mirrors.
- /sitemap.xml lists canonical HTML routes.
- /robots.txt advertises the sitemap.

## Analysis Rule

Use status_events.jsonl as the BehaviorLog history authority. Treat occurrences.jsonl current_status as a snapshot only.

Adherence includes only decided Occurrences. Unresolved Occurrences remain separate. Do not infer causes, clinical meaning, or motivation from a Record.

You choose whether to share exports with an external AI service. Separately, where enabled, optional Daily Brief sends disclosed context to OpenAI. Each connected source needs its own model-data choice.

## Canonical Application Pages

- ${siteConfig.trustUrl} is canonical HTML for Trust.
- ${siteConfig.cadenceAppUrl}/privacy is canonical HTML for Privacy.
- ${siteConfig.cadenceAppUrl}/terms is canonical HTML for Terms.

These application-origin pages are not marketing routes and have no marketing Markdown mirrors.
`,
  },
  {
    routeId: "contact",
    path: "/contact",
    markdownPath: "/contact.md",
    type: "about",
    title: "Contact",
    navLabel: "Contact",
    description: "How to reach Cadence: an email address for questions and feedback, GitHub issues for bugs and requests, and an email address for privacy and private reports.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: `# Contact

${contactChannels.map((channel) => `- ${channel.purpose}: [${channel.label}](${channel.href})`).join("\n")}
`,
  },
  {
    routeId: "about",
    path: "/about",
    markdownPath: "/about.md",
    type: "about",
    title: "About Cadence",
    navLabel: "About",
    description:
      "Cadence as a behavioral remodeling assistant: its purpose, its measure, the principles of the Record, current product scope, vocabulary, and implementation links.",
    lastModified: siteConfig.lastModified,
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: `# About Cadence

Cadence is a behavioral remodeling assistant. Behavioral remodeling is the purpose: a person deliberately changes what they repeat. Adherence is the measure. Cadence is the assistant: it arranges the day, keeps the record and reports on it. The person decides what to change.

## Behavioral Remodeling

Most of a day repeats. Cadence makes the repeating part visible, then measurable. A Behavior can change over time. Cadence keeps its Schedule, Occurrences, Decisions, and optional Context available for review. JSON and BehaviorLog exports preserve title and description definition history; Cadence does not present a full in-app revision browser. ${statusDefinitions.completed} ${statusDefinitions.notCompleted} ${statusDefinitions.unresolved}

## Six Record Principles

1. Explicit Decisions: only the user declares an Occurrence Completed or Not Completed.
2. Preserved Context: notes and elapsed time do not rewrite an earlier Decision. JSON and BehaviorLog exports preserve title and description definition history.
3. Longitudinal review: Cadence separates Unresolved Occurrences and shows Adherence across 7, 30, or 90 days.
4. Portable Records: export the complete Record as ${exportFormats.join(", ")}.
5. Changes on your yes: Daily Brief, Chat and connected AI clients propose; a change happens only when the user confirms it.
6. Measures, defined: Adherence is the share of decided Occurrences marked Completed. Cadence measures it and promises no outcome.

## Current Product Scope

Cadence runs on the web and on the Mac. It covers Behaviors and their Schedules, a Timeline with calendar events and leave times, explicit Decisions, notes, routines with steps, Periods, reminders, Adherence review, elapsed time, a Daily Brief, Chat and complete exports. Claude, ChatGPT and other AI clients can connect through MCP.

${aiDisclosure}

Cadence is single-player. It is not a social tracker, a collaboration product or a medical tool, and it makes no health claims. ${priceStatement}

## Cadence and BehaviorLog

Cadence is the assistant where a user plans the day and keeps a Record. BehaviorLog is the open standard that packages behavior Records for inspection and exchange between tools.

## Implementation

- Cadence source: ${siteConfig.githubUrl}
- BehaviorLog standard: ${siteConfig.standardUrl}
- Trust: ${siteConfig.trustUrl}
- Privacy: ${siteConfig.cadenceAppUrl}/privacy
`,
  },
  ...developerPages.map((page): MarketingRoute => ({
    routeId: `developers/${page.slug || "overview"}`,
    path: page.slug ? `/developers/${page.slug}` : "/developers",
    markdownPath: page.slug ? `/developers/${page.slug}.md` : "/developers.md",
    type: "documentation",
    title: page.title,
    navLabel: page.title,
    description: page.description,
    lastModified: "2026-10-18",
    includeInSitemap: true,
    includeInLlms: true,
    includeInMarkdownMirror: true,
    markdown: page.markdown,
    sourcePath: page.slug.startsWith("tools/") ? "src/data/developer-reference.json" : "src/data/developers.ts",
  })),
] as const satisfies MarketingRoute[];

export type MarketingRouteId = (typeof marketingRoutes)[number]["routeId"];

export function getRouteById(routeId: MarketingRouteId): MarketingRoute {
  const route = marketingRoutes.find((entry) => entry.routeId === routeId);

  if (!route) {
    throw new Error(`Unknown marketing route: ${routeId}`);
  }

  return route;
}

export function getCanonicalUrl(path: string): string {
  return new URL(path, siteConfig.marketingSiteUrl).toString();
}

export function getRouteManifest() {
  return marketingRoutes.map((route) => ({
    url: getCanonicalUrl(route.path),
    route_id: route.routeId,
    type: route.type,
    title: route.title,
    description: route.description,
    canonical_url: getCanonicalUrl(route.path),
    markdown_url: getCanonicalUrl(route.markdownPath),
    last_modified: route.lastModified,
    language: siteConfig.language,
    is_public: true,
    include_in_sitemap: route.includeInSitemap,
    include_in_llms: route.includeInLlms,
    include_in_feed: false,
    include_in_markdown_mirror: route.includeInMarkdownMirror,
    source_path: (route as MarketingRoute).sourcePath ?? `src/pages${route.path === "/" ? "/index" : route.path}.astro`,
  }));
}

export function markdownWithFrontmatter(route: MarketingRoute): string {
  return [
    "---",
    `title: ${JSON.stringify(route.title)}`,
    `description: ${JSON.stringify(route.description)}`,
    `canonical_url: ${getCanonicalUrl(route.path)}`,
    `last_updated: ${route.lastModified}`,
    "status: stable",
    `source: ${route.sourcePath ?? `src/pages${route.path === "/" ? "/index" : route.path}.astro`}`,
    "---",
    "",
    route.markdown.trim(),
    "",
  ].join("\n");
}
