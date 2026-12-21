const env = import.meta.env as Readonly<{
  SITE?: string;
  PUBLIC_CADENCE_APP_URL?: string;
}>;

export const siteConfig = {
  name: "Cadence",
  shortName: "Cadence",
  language: "en",
  marketingSiteUrl:
    env.SITE ?? "https://cadence-marketing-two.vercel.app",
  description:
    "Cadence puts your recurring behaviors and your calendar on one timeline, records what you did, and makes that record available to the AI you already use.",
  cadenceAppUrl:
    env.PUBLIC_CADENCE_APP_URL ?? "https://cadence-blush-three.vercel.app",
  standardUrl: "https://github.com/emixd12/BehaviorLog-Bundle",
  githubUrl: "https://github.com/cadence-me/cadence",
  desktopDownloadUrl:
    "https://github.com/cadence-me/cadence/releases/download/desktop-stable/Cadence_aarch64.dmg",
  exampleBundlePath: "/examples/cadence-demo.behaviorlog.zip",
  lastModified: "2026-12-19",
  trustUrl: `${env.PUBLIC_CADENCE_APP_URL ?? "https://cadence-blush-three.vercel.app"}/trust`,
  trustEvidenceUrl: `${env.PUBLIC_CADENCE_APP_URL ?? "https://cadence-blush-three.vercel.app"}/api/public/trust-evidence`,
} as const;

/** Public price statement (docs/NARRATIVE.md, "Price"). Name no figure, tier or limit. */
export const priceStatement = "Cadence is free during the beta. It will not stay free.";

/**
 * The one limit line beside every AI claim (docs/NARRATIVE.md, "AI and agents").
 * Checked against the production Privacy notice on December 19, 2026.
 */
export const aiDisclosure =
  "When you turn on AI features in Settings, Daily Brief and Chat send selected tracking information to OpenAI. Each has its own switch, and calendar context needs its own choice. AI clients you connect through MCP can read your tracking records and make changes you confirm. Calendar data, travel data and Daily Brief content are never shared through MCP, and MCP cannot delete anything.";

export const primaryCtas = {
  beginRecord: {
    label: "Start your record",
    href: `${siteConfig.cadenceAppUrl}/login`,
  },
  tryCadence: {
    label: "Try Cadence",
    href: `${siteConfig.cadenceAppUrl}/login`,
  },
  logIn: {
    label: "Log in",
    href: `${siteConfig.cadenceAppUrl}/login`,
  },
  downloadMac: {
    label: "Download for Mac",
    href: siteConfig.desktopDownloadUrl,
  },
  readStandard: {
    label: "Read BehaviorLog",
    href: siteConfig.standardUrl,
  },
  viewStandardRepository: {
    label: "View BehaviorLog repository",
    href: siteConfig.standardUrl,
  },
  downloadExample: {
    label: "Download Example Bundle",
    href: siteConfig.exampleBundlePath,
  },
  viewGithub: {
    label: "View on GitHub",
    href: siteConfig.githubUrl,
  },
} as const;
