import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { REPO_ROOT, sourceFiles } from "./helpers/governance-source-files";

/**
 * A variable whose name starts with NEXT_PUBLIC_, VITE_ or PUBLIC_ is inlined
 * into a bundle that every browser or installed app downloads. Such a name
 * that also looks like a credential must be on the short list below.
 *
 * Covered: every such name written in source or configuration files and in
 * `.env.example`. Not covered: `tests/` (which names bad examples on
 * purpose), dot-directories, and a secret given a name that does not match
 * the pattern.
 */

const PUBLIC_NAME = /\b(?:NEXT_PUBLIC|VITE|PUBLIC)_[A-Z0-9_]+/g;
const LOOKS_SECRET = /KEY|SECRET|TOKEN|PASSWORD|SERVICE_ROLE/;

/** Names that are public by design. Each value says why the value is safe in a browser. */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  // Supabase issues the publishable key for browsers. It grants only what RLS grants.
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "Supabase publishable key; access is limited by RLS.",
  // The legacy name for the same kind of key, still read as a fallback.
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "Supabase legacy anon key; access is limited by RLS.",
  // The Mac bundle's copies of the two keys above.
  VITE_SUPABASE_PUBLISHABLE_KEY: "Supabase publishable key in the Mac bundle; access is limited by RLS.",
  VITE_SUPABASE_ANON_KEY: "Supabase legacy anon key in the Mac bundle; access is limited by RLS.",
  // The public half of the Web Push key pair. The browser needs it to subscribe.
  // The private half is VAPID_PRIVATE_KEY and stays on the server.
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "Web Push VAPID public key; the browser must have it to subscribe.",
};

function secretLookingPublicNames(inputs: Array<{ file: string; text: string }>): Map<string, string> {
  const found = new Map<string, string>();
  for (const { file, text } of inputs) {
    for (const [name] of text.matchAll(PUBLIC_NAME)) {
      if (LOOKS_SECRET.test(name) && !found.has(name)) found.set(name, file);
    }
  }
  return found;
}

function unlistedNames(found: Map<string, string>, allowed: Record<string, string>): string[] {
  return [...found].filter(([name]) => !(name in allowed)).map(([name, file]) => `${name} (first seen in ${file})`);
}

function formatProblems(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "These environment variable names are public and look like credentials:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "A NEXT_PUBLIC_, VITE_ or PUBLIC_ prefix ships the value to every browser and into every",
    "installed copy of Cadence for Mac. Anyone can read it.",
    "If the value is a secret, drop the prefix, read it only in server code (a route handler, a",
    "Server Action or lib/services) and add the new name to .env.example.",
    "If the value is public by design, add the name with its reason to PUBLIC_BY_DESIGN in",
    "tests/governance-public-env-names.test.ts, in the same change.",
  ].join("\n");
}

describe("public environment variable names", () => {
  const envExample = { file: ".env.example", text: fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8") };
  const found = secretLookingPublicNames([envExample, ...sourceFiles()]);

  it("finds the known public keys, so the scan is not vacuous", () => {
    expect(found.has("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")).toBe(true);
    expect(found.has("VITE_SUPABASE_PUBLISHABLE_KEY")).toBe(true);
    expect(found.has("NEXT_PUBLIC_VAPID_PUBLIC_KEY")).toBe(true);
  });

  it("allows a secret-looking public name only when it is public by design", () => {
    expect(formatProblems(unlistedNames(found, PUBLIC_BY_DESIGN))).toBe("");
  });

  it("keeps the public-by-design list to names still in use", () => {
    expect(Object.keys(PUBLIC_BY_DESIGN).filter((name) => !found.has(name))).toEqual([]);
  });

  it("fails on a new public name that looks like a credential", () => {
    const bad = secretLookingPublicNames([
      { file: ".env.example", text: "NEXT_PUBLIC_SEQUENZY_API_KEY=\nVITE_HEVY_TOKEN=\nPUBLIC_SIGNING_SECRET=\n" },
      { file: "lib/x.ts", text: "process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE; import.meta.env.VITE_DB_PASSWORD" },
    ]);
    const problems = unlistedNames(bad, PUBLIC_BY_DESIGN);
    expect(problems).toEqual([
      "NEXT_PUBLIC_SEQUENZY_API_KEY (first seen in .env.example)",
      "VITE_HEVY_TOKEN (first seen in .env.example)",
      "PUBLIC_SIGNING_SECRET (first seen in .env.example)",
      "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE (first seen in lib/x.ts)",
      "VITE_DB_PASSWORD (first seen in lib/x.ts)",
    ]);
    expect(formatProblems(problems)).toContain("ships the value to every browser");
  });

  it("ignores public names that do not look like credentials and server-only names", () => {
    const fine = secretLookingPublicNames([
      { file: ".env.example", text: "NEXT_PUBLIC_SITE_URL=\nVITE_CADENCE_ALONGSIDE=\nPUBLIC_CADENCE_APP_URL=\nSEQUENZY_API_KEY=\nCADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY=\n" },
    ]);
    expect([...fine.keys()]).toEqual([]);
  });
});
