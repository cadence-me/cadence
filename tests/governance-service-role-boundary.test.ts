import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { isClientModule, REPO_ROOT, sourceCode, stripComments, type SourceFile } from "./helpers/governance-source-files";

/**
 * The Supabase service role bypasses Row Level Security. Two rules:
 *
 * (a) Only the files listed below may import `lib/supabase/admin`, call
 *     `getSupabaseServiceRoleConfig` or name `SUPABASE_SERVICE_ROLE_KEY`.
 * (b) No client-side or shipped-to-a-device file may do so, listed or not:
 *     `components/`, `packages/`, `apps/desktop/`, `apps/marketing/` and any
 *     file whose first statement is "use client".
 *
 * Not covered: `tests/` and dot-directories such as `.claude/skills`, and a
 * key that reaches a client by a route other than these three names.
 */

const SERVICE_ROLE_VARIABLE = "SUPABASE_SERVICE_ROLE_KEY";
const ADMIN_MODULE = "lib/supabase/admin";
const CONFIG_READER = "getSupabaseServiceRoleConfig";

/** Product code that may use the service role, with the privileged job each one does. */
const PRODUCT_ALLOWLIST: Record<string, string> = {
  "lib/supabase/admin.ts": "Defines the service-role client.",
  "lib/supabase/env.ts": "The one place that reads the variable from the environment.",
  "app/auth/test-login/route.ts": "Test-account sign-in for acceptance runs; refused in production.",
  "app/api/advisor/coach/signals/process/route.ts": "Scheduled coach-signal job: selects which accounts are due.",
  "app/api/connectors/completions/process/route.ts": "Scheduled connector completion job (Ticket 321): selects due accounts.",
  "app/api/travel/leave-reminders/process/route.ts": "Scheduled leave reminder job (Ticket 276): selects due accounts.",
  "lib/services/reminder.service.ts": "Scheduled reminder delivery across accounts.",
  "lib/services/occurrence.service.ts": "Scheduled occurrence horizon sync across accounts.",
  "lib/services/account.service.ts": "Account deletion, which removes the auth user.",
  "lib/services/oauth-maintenance.service.ts": "Scheduled purge of expired OAuth records.",
  "lib/services/oauth/server.ts": "OAuth token-endpoint functions, which run before any user session exists.",
  "lib/services/agent-run-maintenance.service.ts": "Scheduled purge of expired advisor run contents.",
  "lib/services/place-labels.service.ts": "Scheduled purge of expired place labels.",
  "lib/services/account-sync-maintenance.service.ts": "Scheduled purge of account sync change-index tombstones (Ticket 410).",
  "lib/services/google-calendar.service.ts": "Reads sealed Calendar connections for an MCP grant's user.",
  "lib/db/google-calendar.repo.ts": "Sealed Google credentials in the private schema.",
  "lib/db/connectors.repo.ts": "Sealed connector credentials in the private schema.",
  "lib/db/apple-sign-in.repo.ts": "Sealed Apple sign-in tokens in the private schema.",
};

/** Local tooling that passes a local stack's key to a child process or a fixture. None of it ships. */
const TOOLING_ALLOWLIST: Record<string, string> = {
  "scripts/check-public-source-boundary.mjs": "Names the variable to refuse it in public source.",
  "scripts/load-test-fixtures.mjs": "Load-test fixtures on a local or rehearsal stack.",
  "scripts/load-test-local-runtime.mjs": "Starts the app against the local stack for load tests.",
  "scripts/load-test-mutation-suite.mjs": "Load-test suite on a local or rehearsal stack.",
  "scripts/load-test-protocol-smoke.mjs": "Load-test smoke on a local or rehearsal stack.",
  "scripts/load-test-read-suite.mjs": "Load-test suite on a local or rehearsal stack.",
  "scripts/local/env.mjs": "npm run local: puts the loopback stack's own service key into the proven local environment.",
  "scripts/local/mcp-entry.ts": "npm run local:mcp: registers and removes OAuth clients on the loopback stack.",
  "scripts/local/seed-entry.ts": "npm run local -- seed: creates and deletes the seeded accounts on the loopback stack.",
  "scripts/run-local-timing-app.mjs": "Starts the app against the local stack for timing runs.",
  "scripts/smoke-oauth-local.mjs": "Local OAuth smoke against the local stack.",
  "scripts/supabase-rls-smoke.mjs": "RLS smoke: creates and removes its two test users.",
  "scripts/supabase-test-login-cleanup.mjs": "Removes test-login users.",
};

const ALLOWLIST = new Set([...Object.keys(PRODUCT_ALLOWLIST), ...Object.keys(TOOLING_ALLOWLIST)]);

const FORBIDDEN_ROOTS = ["components/", "packages/", "apps/desktop/", "apps/marketing/"];

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\1/g;

/** Resolves an import specifier to a repository-relative module path without its extension. */
function resolveSpecifier(file: string, specifier: string): string | null {
  let resolved: string;
  if (specifier.startsWith("@/")) resolved = specifier.slice(2);
  else if (specifier.startsWith(".")) resolved = path.posix.join(path.posix.dirname(file), specifier);
  else resolved = specifier;
  return path.posix.normalize(resolved).replace(/\.(?:[cm]?[jt]sx?)$/, "");
}

/** The ways a file reaches the service role, as short phrases. Empty when it does not. */
function serviceRoleUses({ file, text }: SourceFile): string[] {
  const uses: string[] = [];
  const importsAdmin = [...text.matchAll(SPECIFIER)].some((match) => {
    const resolved = resolveSpecifier(file, match[2]);
    return resolved === ADMIN_MODULE || resolved?.endsWith(`/${ADMIN_MODULE}`);
  });
  if (importsAdmin && file !== `${ADMIN_MODULE}.ts`) uses.push(`imports ${ADMIN_MODULE}`);
  if (text.includes(SERVICE_ROLE_VARIABLE)) uses.push(`names ${SERVICE_ROLE_VARIABLE}`);
  if (text.includes(CONFIG_READER)) uses.push(`uses ${CONFIG_READER}`);
  if (file === `${ADMIN_MODULE}.ts` && uses.length === 0) uses.push("defines the service-role client");
  return uses;
}

function isForbiddenPlace(source: SourceFile): string | null {
  const root = FORBIDDEN_ROOTS.find((prefix) => source.file.startsWith(prefix));
  if (root) return `it is under ${root}`;
  if (isClientModule(source.text)) return 'it starts with "use client"';
  return null;
}

function unlistedUses(sources: SourceFile[], allowlist: Set<string>): string[] {
  return sources.flatMap((source) => {
    const uses = serviceRoleUses(source);
    return uses.length > 0 && !allowlist.has(source.file) ? [`${source.file} ${uses.join(" and ")}`] : [];
  });
}

function clientSideUses(sources: SourceFile[]): string[] {
  return sources.flatMap((source) => {
    const uses = serviceRoleUses(source);
    const place = isForbiddenPlace(source);
    return uses.length > 0 && place ? [`${source.file} ${uses.join(" and ")}, and ${place}`] : [];
  });
}

function formatUnlisted(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "These files use the Supabase service role and are not on the allowlist:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "The service role bypasses Row Level Security. User data goes through RLS as the user:",
    "use the server client from lib/supabase/server.ts (or the integration-token client for an",
    "MCP grant) and let the policies decide. The service role is for the listed privileged jobs",
    "only: scheduled cross-account selection, sealed credentials, the OAuth token endpoint and",
    "account deletion.",
    "If this file is a new privileged job, read `node scripts/security.mjs context --path <file>`",
    "first, then add the file with a one-line reason to PRODUCT_ALLOWLIST (or TOOLING_ALLOWLIST for",
    "a local script) in tests/governance-service-role-boundary.test.ts, in the same change.",
  ].join("\n");
}

function formatClientSide(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "These files can reach a browser or a user's device and must never touch the service role:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "A service-role key in a bundle gives every visitor full access to every account.",
    "Nothing under components/, packages/, apps/desktop/ or apps/marketing/, and no \"use client\"",
    "file, may import lib/supabase/admin or name SUPABASE_SERVICE_ROLE_KEY. No allowlist entry",
    "changes this. Move the privileged step into a Server Action, a route handler or a service in",
    "lib/services and call that. The Mac uses the signed-in user's JWT and hosted RLS.",
  ].join("\n");
}

const SHARED_SOURCES = sourceCode();

describe("service-role boundary", () => {
  // Comments are blanked: a sentence that names the service role is not a use of it.
  const sources = SHARED_SOURCES;

  it("ignores comments and keeps strings when it blanks comments", () => {
    const text = 'const url = "https://x.test/a"; // SUPABASE_SERVICE_ROLE_KEY\n/* createAdminClient\n */ call();\n';
    const stripped = stripComments(text, "lib/a.ts");
    expect(stripped).toContain('"https://x.test/a"');
    expect(stripped).toContain("call();");
    expect(stripped).not.toMatch(/SERVICE_ROLE|createAdminClient/);
    expect(stripped.split("\n")).toHaveLength(text.split("\n").length);
    expect(stripComments("# SECRET\nkey: 1 # kept\n", "a.yml")).toBe("        \nkey: 1 # kept\n");
    // A quote inside a regular expression must not hide the next line.
    expect(stripComments("const q = /\"/;\n// gone\nlive();\n", "a.ts")).not.toContain("gone");
  });

  it("finds the current importers, so the scan is not vacuous", () => {
    const users = sources.filter((source) => serviceRoleUses(source).length > 0).map((source) => source.file);
    expect(users).toContain("lib/services/reminder.service.ts");
    expect(users).toContain("lib/services/google-calendar.service.ts"); // dynamic import()
    expect(users).toContain("lib/services/oauth/server.ts"); // getSupabaseServiceRoleConfig
    expect(sources.length).toBeGreaterThan(500);
  });

  it("limits the service role to the allowlisted files", () => {
    expect(formatUnlisted(unlistedUses(sources, ALLOWLIST))).toBe("");
  });

  it("has no allowlist entry for a file that no longer uses the service role", () => {
    const users = new Set(sources.filter((source) => serviceRoleUses(source).length > 0).map((source) => source.file));
    expect([...ALLOWLIST].filter((file) => !users.has(file))).toEqual([]);
  });

  it("keeps the service role out of client-side and shipped code", () => {
    expect(formatClientSide(clientSideUses(sources))).toBe("");
  });

  it("allowlists nothing in a client-side or shipped place", () => {
    expect([...ALLOWLIST].filter((file) => FORBIDDEN_ROOTS.some((root) => file.startsWith(root)))).toEqual([]);
  });

  it("fails on a new importer, in every import form", () => {
    const forms = [
      'import { createServiceRoleClient } from "@/lib/supabase/admin";',
      "import { createServiceRoleClient } from '../../lib/supabase/admin';",
      'const { createServiceRoleClient } = await import("@/lib/supabase/admin");',
      'const admin = require("../supabase/admin.ts");',
      "const key = process.env.SUPABASE_SERVICE_ROLE_KEY;",
      'import { getSupabaseServiceRoleConfig } from "@/lib/supabase/env";',
    ];
    for (const text of forms) {
      const problems = unlistedUses([{ file: "lib/services/behavior.service.ts", text }], ALLOWLIST);
      expect(problems, text).toHaveLength(1);
      expect(formatUnlisted(problems)).toContain("goes through RLS as the user");
      expect(formatUnlisted(problems)).toContain("listed privileged jobs");
    }
    expect(unlistedUses([{ file: "lib/services/behavior.service.ts", text: 'import { createClient } from "@/lib/supabase/server";' }], ALLOWLIST)).toEqual([]);
    expect(unlistedUses([{ file: "lib/services/reminder.service.ts", text: forms[0] }], ALLOWLIST)).toEqual([]);
  });

  it("fails in a client-side place even when the file is allowlisted", () => {
    const importAdmin = 'import { createServiceRoleClient } from "@/lib/supabase/admin";';
    expect(clientSideUses([{ file: "components/settings/Danger.tsx", text: importAdmin }])).toHaveLength(1);
    expect(clientSideUses([{ file: "packages/core/src/services/x.ts", text: "SUPABASE_SERVICE_ROLE_KEY" }])).toHaveLength(1);
    expect(clientSideUses([{ file: "apps/desktop/src-tauri/src/lib.rs", text: 'env!("SUPABASE_SERVICE_ROLE_KEY")' }])).toHaveLength(1);
    expect(clientSideUses([{ file: "apps/marketing/src/pages/index.astro", text: "import.meta.env.SUPABASE_SERVICE_ROLE_KEY" }])).toHaveLength(1);

    const clientFile = { file: "lib/services/reminder.service.ts", text: `// note\n"use client";\n${importAdmin}` };
    const problems = clientSideUses([clientFile]);
    expect(problems).toHaveLength(1);
    expect(formatClientSide(problems)).toContain("No allowlist entry");
    expect(clientSideUses([{ file: "app/x/actions.ts", text: `"use server";\n${importAdmin}` }])).toEqual([]);
  });
});

// Public environment variable names (NEXT_PUBLIC_, VITE_, PUBLIC_) that look like credentials
// must be on PUBLIC_BY_DESIGN below. Shares SHARED_SOURCES so the repo walk runs once.
const PUBLIC_NAME = /\b(?:NEXT_PUBLIC|VITE|PUBLIC)_[A-Z0-9_]+/g;
const LOOKS_SECRET = /KEY|SECRET|TOKEN|PASSWORD|SERVICE_ROLE/;
const PUBLIC_BY_DESIGN: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "Supabase publishable key; access is limited by RLS.",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "Supabase legacy anon key; access is limited by RLS.",
  VITE_SUPABASE_PUBLISHABLE_KEY: "Supabase publishable key in the Mac bundle; access is limited by RLS.",
  VITE_SUPABASE_ANON_KEY: "Supabase legacy anon key in the Mac bundle; access is limited by RLS.",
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

function unlistedPublicNames(found: Map<string, string>, allowed: Record<string, string>): string[] {
  return [...found].filter(([name]) => !(name in allowed)).map(([name, file]) => `${name} (first seen in ${file})`);
}

function formatPublicEnvProblems(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "These environment variable names are public and look like credentials:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "A NEXT_PUBLIC_, VITE_ or PUBLIC_ prefix ships the value to every browser and into every installed copy of Cadence for Mac.",
    "Drop the prefix for secrets, or add public-by-design names to PUBLIC_BY_DESIGN in tests/governance-service-role-boundary.test.ts.",
  ].join("\n");
}

describe("public environment variable names", () => {
  const envExample = { file: ".env.example", text: fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8") };
  const found = secretLookingPublicNames([envExample, ...SHARED_SOURCES]);

  it("finds the known public keys, allows only public-by-design names, and keeps the list current", () => {
    expect(found.has("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")).toBe(true);
    expect(found.has("VITE_SUPABASE_PUBLISHABLE_KEY")).toBe(true);
    expect(found.has("NEXT_PUBLIC_VAPID_PUBLIC_KEY")).toBe(true);
    expect(formatPublicEnvProblems(unlistedPublicNames(found, PUBLIC_BY_DESIGN))).toBe("");
    expect(Object.keys(PUBLIC_BY_DESIGN).filter((name) => !found.has(name))).toEqual([]);
  });

  it("fails on new secret-looking public names and ignores non-secret or server-only names", () => {
    const bad = secretLookingPublicNames([
      { file: ".env.example", text: "NEXT_PUBLIC_SEQUENZY_API_KEY=\nVITE_HEVY_TOKEN=\nPUBLIC_SIGNING_SECRET=\n" },
      { file: "lib/x.ts", text: "process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE; import.meta.env.VITE_DB_PASSWORD" },
    ]);
    const problems = unlistedPublicNames(bad, PUBLIC_BY_DESIGN);
    expect(problems).toEqual([
      "NEXT_PUBLIC_SEQUENZY_API_KEY (first seen in .env.example)",
      "VITE_HEVY_TOKEN (first seen in .env.example)",
      "PUBLIC_SIGNING_SECRET (first seen in .env.example)",
      "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE (first seen in lib/x.ts)",
      "VITE_DB_PASSWORD (first seen in lib/x.ts)",
    ]);
    expect(formatPublicEnvProblems(problems)).toContain("ships the value to every browser");

    const fine = secretLookingPublicNames([
      { file: ".env.example", text: "NEXT_PUBLIC_SITE_URL=\nVITE_CADENCE_ALONGSIDE=\nPUBLIC_CADENCE_APP_URL=\nSEQUENZY_API_KEY=\nCADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY=\n" },
    ]);
    expect([...fine.keys()]).toEqual([]);
  });
});
