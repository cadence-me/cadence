import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { STATUS_MAX_BYTES } from "./archive-status.mjs";

const root = process.cwd();
const failures = [];
const notes = [];

function assert(condition, message) {
  if (!condition) failures.push(message);
}

function filePath(relativePath) {
  return path.join(root, relativePath);
}

function exists(relativePath) {
  return fs.existsSync(filePath(relativePath));
}

function read(relativePath) {
  const absolutePath = filePath(relativePath);
  if (!fs.existsSync(absolutePath)) return "";
  return fs.readFileSync(absolutePath, "utf8");
}

/** The monthly STATUS archive files, which the same merges touch. */
function statusArchiveFiles() {
  const dir = "docs/status/archive";
  if (!exists(dir)) return [];
  return fs
    .readdirSync(filePath(dir))
    .filter((file) => file.endsWith(".md"))
    .map((file) => `${dir}/${file}`);
}

function readJson(relativePath) {
  return JSON.parse(read(relativePath));
}

function walk(relativePath) {
  const start = filePath(relativePath);
  if (!fs.existsSync(start)) return [];
  const results = [];
  const stack = [start];

  while (stack.length > 0) {
    const current = stack.pop();
    const stat = fs.statSync(current);

    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(current)) {
        if (["node_modules", ".git", ".next", ".supabase", "dist", "coverage", "target"].includes(child)) {
          continue;
        }
        stack.push(path.join(current, child));
      }
      continue;
    }

    results.push(path.relative(root, current));
  }

  return results.sort();
}

function sourceEnvironmentVariables() {
  const sourceFiles = ["app", "components", "lib", "apps", "scripts"]
    .flatMap(walk)
    .filter((file) => /\.(?:astro|[cm]?[jt]sx?)$/.test(file));
  const names = new Set();
  const pattern =
    /(?:process\.env\.|import\.meta\.env\.|\b(?:env|mergedEnv)\.)([A-Z][A-Z0-9_]*)/g;

  for (const sourceFile of sourceFiles) {
    for (const match of read(sourceFile).matchAll(pattern)) {
      // Vite sets this from the build mode; nobody configures it.
      if (match[0] !== "import.meta.env.DEV") names.add(match[1]);
    }
  }

  return [...names].sort();
}

function documentedEnvironmentVariables(content) {
  return new Set(
    [...content.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]),
  );
}

function migrationRequiresExplicitTransaction(content) {
  return (
    /\bset\s+not\s+null\b/i.test(content) ||
    /^\s*--[^\n]*\bbackfill\b/im.test(content) ||
    /^\s*update\s+(?:public\.)?[a-z_][a-z0-9_]*\b/im.test(content) ||
    /\binsert\s+into\b[\s\S]*?\bselect\b/i.test(content)
  );
}

function hasExplicitTransaction(content) {
  const withoutComments = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*--.*$/gm, "")
    .trim();

  return /^begin\s*;/i.test(withoutComments) && /commit\s*;\s*$/i.test(withoutComments);
}

// Files that are tracked on purpose although .gitignore matches them.
// Add a path here only when the committed copy is the evidence itself.
export const TRACKED_IGNORED_ALLOWLIST = new Set([
  ".intent/artifacts/legal232/approved.json",
  ".intent/artifacts/verify232-legal/review-evidence.json",
]);

function runGit(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

/**
 * Lists tracked files that .gitignore also matches, outside the allowlist.
 * Returns null (skip) when git is unavailable, the command fails, or `cwd` is
 * not the top of a Git work tree. Only paths that exist in the working tree
 * count: the Dagger `test` check mounts another commit's .git data under a
 * source tree that excludes ignored files, so its index can name ignored files
 * this tree does not have. Those are not this tree's problem.
 */
export function trackedIgnoredFiles(cwd, allowlist = TRACKED_IGNORED_ALLOWLIST) {
  const topLevel = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (topLevel === null) return null;
  try {
    if (fs.realpathSync(topLevel.trim()) !== fs.realpathSync(cwd)) return null;
  } catch {
    return null;
  }
  const listed = runGit(cwd, ["ls-files", "-z", "-ci", "--exclude-standard"]);
  if (listed === null) return null;
  return [...new Set(listed.split("\0").filter(Boolean))]
    .filter((file) => !allowlist.has(file))
    .filter((file) => fs.existsSync(path.join(cwd, file)))
    .sort();
}

/**
 * Finds `## Ticket NNN:` headings that repeat a ticket ID. IDs compare with
 * leading zeros removed, so `001` and `1` collide but `025` and `025A` do not.
 */
export function duplicateTicketHeadings(content) {
  const firstLineById = new Map();
  const duplicates = [];
  content.split("\n").forEach((line, index) => {
    const match = /^## Ticket (\d+)([A-Z]?):/.exec(line);
    if (!match) return;
    const id = `${match[1].replace(/^0+(?=\d)/, "")}${match[2]}`;
    const lineNumber = index + 1;
    if (firstLineById.has(id)) {
      duplicates.push({ id, firstLine: firstLineById.get(id), duplicateLine: lineNumber });
    } else {
      firstLineById.set(id, lineNumber);
    }
  });
  return duplicates;
}

// AGENTS.md is loaded into every agent session, so every byte of it is paid for on
// every task. An ablation (docs/qa/2026-12-03-instruction-ablation) measured what the
// text buys; the cap keeps the file from growing back. Before raising it, turn the new
// rule into a check, lint or test.
export const AGENTS_MAX_BYTES = 4_000;

const CITED_PATH = /^(?:[\w.()[\]-]+\/)+[\w.()[\]-]*$|^[\w.-]+\.(?:md|json|mjs|ts|tsx|sh|yml|toml)$/;
// Placeholders that show the shape of a path, not a real file.
const CITED_PATH_EXAMPLES = new Set(["tests/x.test.ts", "origin/main"]);
// `next dev` appends this block and rewrites it. It is not ours to cap or check.
const TOOL_BLOCK_HEADING = "\n## This is NOT the Next.js you know";

/** The part of AGENTS.md that people here write: everything before the tool-written block. */
export function ownedInstructions(content) {
  const start = content.indexOf(TOOL_BLOCK_HEADING);
  return start === -1 ? content : content.slice(0, start);
}

/**
 * Returns the repository paths and `npm run` scripts that instruction text cites in
 * backticks but that do not exist. Instructions that name a missing file or command
 * send every reader on a failed search.
 */
export function brokenCitations(content, { pathExists, scripts }) {
  const broken = [];
  for (const [, cited] of content.matchAll(/`([^`\n]+)`/g)) {
    const script = /^npm run ([\w:-]+)/.exec(cited);
    if (script) {
      if (!scripts.has(script[1])) broken.push(`npm run ${script[1]}`);
      continue;
    }
    if (!CITED_PATH.test(cited) || CITED_PATH_EXAMPLES.has(cited)) continue;
    // Slash prose such as `read/write` or `GET/POST` is not a path: a path with a
    // directory starts at a top-level entry of the repository.
    if (cited.includes("/") && !pathExists(cited.split("/")[0])) continue;
    if (!pathExists(cited.replace(/\/$/, ""))) broken.push(cited);
  }
  return [...new Set(broken)];
}

function runAgentsCheck() {
  // Only files that a script or check parses. A document that nothing reads is
  // not required to exist: a check must not pin prose in place.
  const requiredFiles = [
    "AGENTS.md",
    "STATUS.md",
    "README.md",
    ".env.example",
    "package.json",
    "docs/TICKETS.md",
    "docs/DECISIONS.md",
    "interaction-registry.json",
    "interaction-registry.schema.json",
    "interaction-markers.lock.json",
    "scripts/check-interactions.mjs",
    "scripts/check-load-test-interactions.mjs",
    "scripts/check-load-test-mutation-evidence.mjs",
    "scripts/load-test-cleanup.mjs",
    "scripts/load-test-fixtures.mjs",
    "scripts/load-test-integrity.mjs",
    "scripts/load-test-fake-sequenzy.mjs",
    "scripts/load-test-hosted-preflight.mjs",
    "scripts/launch-cost-preflight.mjs",
    "scripts/launch-surge-drill.mjs",
    "scripts/load-test-local-runtime.mjs",
    "scripts/load-test-mutation-report.mjs",
    "scripts/load-test-mutation-suite.mjs",
    "scripts/load-test-provision.mjs",
    "scripts/load-test-read-report.mjs",
    "scripts/load-test-read-suite.mjs",
    "scripts/load-test-seed.mjs",
    "load-tests/read_locustfile.py",
    "load-tests/mutation_locustfile.py",
    "load-tests/cadence_load/actions.py",
    "load-tests/cadence_load/integrity.py",
    "load-tests/cadence_load/mutation_shapes.py",
    "load-tests/cadence_load/users/contention.py",
    "load-tests/cadence_load/users/daily.py",
    "load-tests/cadence_load/users/exporter.py",
    "load-tests/cadence_load/users/maintainer.py",
    "load-tests/cadence_load/users/operator.py",
    "load-tests/cadence_load/users/reviewer.py",
    "load-tests/cadence_load/users/timezone.py",
    "load-tests/scenarios/interaction-map.json",
    "load-tests/scenarios/mutation-profiles.json",
    "load-tests/scenarios/profiles.json",
    "load-tests/requirements.txt",
  ];

  for (const file of requiredFiles) {
    assert(exists(file), `Required agent/source-of-truth file is missing: ${file}`);
  }

  const packageJson = readJson("package.json");
  const requiredScripts = [
    "lint",
    "typecheck",
    "test",
    "build",
    "agents:check",
    "codegen",
    "codegen:check",
    "interactions:check",
    "map:check",
    "resolvers:check",
    "core:check",
    "load:install",
    "load:manifest:check",
    "load:python:test",
    "load:web",
    "load:protocol:smoke",
    "load:provision",
    "load:seed",
    "load:integrity",
    "load:cleanup",
    "load:read:smoke",
    "load:read:baseline",
    "load:read:ramp",
    "load:read:full",
    "load:mutation:smoke",
    "load:mutation:baseline",
    "load:mutation:ramp",
    "load:mutation:spike",
    "load:mutation:soak",
    "load:mutation:breakpoint",
    "load:mutation:timezone",
    "load:mutation:contention",
    "load:mutation:operator",
    "load:mutation:full",
    "load:mutation:evidence:check",
    "load:hosted:preflight",
    "launch:cost:preflight",
    "launch:surge:drill",
    "smoke:launch-rate-limit:local",
    "supabase",
    "sequenzy",
  ];

  for (const script of requiredScripts) {
    assert(Boolean(packageJson.scripts?.[script]), `package.json is missing script: ${script}`);
  }

  assert(
    Boolean(packageJson.devDependencies?.supabase),
    "Supabase CLI must be installed as a devDependency named `supabase`.",
  );
  assert(
    !packageJson.devDependencies?.["@sequenzy/cli"],
    "Sequenzy CLI must stay isolated from the application dependency graph.",
  );
  assert(
    packageJson.scripts?.sequenzy ===
      "npm exec --yes --package=@sequenzy/cli@0.0.34 -- sequenzy",
    "The Sequenzy script must use the reviewed isolated CLI version.",
  );

  const docsToScan = [
    "AGENTS.md",
    "STATUS.md",
    "README.md",
    ".env.example",
    "package.json",
    ...fs.readdirSync(filePath("docs")).filter((file) => file.endsWith(".md")).map((file) => `docs/${file}`),
    ...walk("docs/status").filter((file) => file.endsWith(".md")),
  ];

  for (const file of docsToScan) {
    const content = read(file);
    assert(!/resend/i.test(content), `Retired email provider reference remains in ${file}. Use Sequenzy instead.`);
  }

  if (exists("STATUS.md")) {
    const statusBytes = fs.statSync(filePath("STATUS.md")).size;
    assert(
      statusBytes <= STATUS_MAX_BYTES,
      `STATUS.md is ${statusBytes} bytes; the limit is ${STATUS_MAX_BYTES}. Run \`npm run status:archive\` to move older entries into docs/status/archive/.`,
    );
  }
  // Ledger files are merged often by parallel sessions; a stray conflict
  // marker (including a diff3 `|||||||` base line) must fail the check.
  const conflictMarkerLine = /^(<{7}|\|{7}|={7}|>{7})(\s|$)/;
  for (const file of [
    "STATUS.md",
    "docs/TICKETS.md",
    "docs/DECISIONS.md",
    "docs/MESSAGING_CHANGES.md",
    "docs/LEGAL.md",
    ...statusArchiveFiles(),
  ]) {
    if (!exists(file)) continue;
    read(file)
      .split("\n")
      .forEach((line, index) => {
        assert(
          !conflictMarkerLine.test(line),
          `${file} line ${index + 1} is a merge conflict marker (\`${line.slice(0, 20)}\`). Resolve the conflict and remove the line.`,
        );
      });
  }

  // Parallel branches each take the next free ticket number, and the union
  // merge driver in .gitattributes keeps both entries, so a collision shows
  // up only as a repeated heading.
  for (const { id, firstLine, duplicateLine } of duplicateTicketHeadings(read("docs/TICKETS.md"))) {
    failures.push(
      `docs/TICKETS.md has two headings for Ticket ${id}: line ${firstLine} and line ${duplicateLine}. Renumber the newer ticket to the next free number and update every reference to it.`,
    );
  }

  // null means skip: no git (the Dagger `agents` check has no .git) or no
  // work tree rooted here.
  const ignoredButTracked = trackedIgnoredFiles(root);
  if (ignoredButTracked !== null) {
    for (const file of ignoredButTracked) {
      failures.push(
        `${file} is tracked by git but .gitignore matches it. Run \`git rm --cached -- ${file}\` to stop tracking it. If it must stay tracked, add it to TRACKED_IGNORED_ALLOWLIST in scripts/check-agents.mjs.`,
      );
    }
  }

  assert(
    exists("docs/status/README.md"),
    "docs/status/README.md must exist; it explains the STATUS.md archive and holds its index.",
  );

  assert(
    !read("README.md").includes("CODEX_FIRST_PROMPT"),
    "README.md must not reference the removed CODEX_FIRST_PROMPT.md bootstrap file.",
  );

  const ownedAgents = ownedInstructions(read("AGENTS.md"));
  const agentsBytes = Buffer.byteLength(ownedAgents);
  assert(
    agentsBytes <= AGENTS_MAX_BYTES,
    `AGENTS.md is ${agentsBytes} bytes before the Next.js block; the limit is ${AGENTS_MAX_BYTES}. Every session loads this file. Put a rule in a check, lint or test whose failure message explains the fix, and keep here only what no check can see.`,
  );
  for (const cited of brokenCitations(ownedAgents, {
    pathExists: exists,
    scripts: new Set(Object.keys(packageJson.scripts ?? {})),
  })) {
    failures.push(`AGENTS.md cites \`${cited}\`, which does not exist. Fix the citation or remove the sentence.`);
  }

  const envExample = read(".env.example");
  const documentedEnvNames = documentedEnvironmentVariables(envExample);
  for (const name of sourceEnvironmentVariables()) {
    assert(
      documentedEnvNames.has(name),
      `.env.example is missing ${name}, which repository source reads.`,
    );
  }

  const missingEnvFixture = read("tests/fixtures/governance/env-source-missing.txt");
  const missingEnvFixtureNames = new Set(
    [...missingEnvFixture.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map(
      (match) => match[1],
    ),
  );
  assert(
    [...missingEnvFixtureNames].some((name) => !documentedEnvironmentVariables("").has(name)),
    "The missing-environment negative fixture must remain absent from its fixture env contract.",
  );

  for (const [index, line] of envExample.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const [key, ...valueParts] = trimmed.split("=");
    const value = valueParts.join("=").trim();
    const allowedLiteralValues = new Set([
      "http://localhost:3000",
      "https://api.sequenzy.com",
      "https://sequenzy.com",
    ]);
    const looksSensitive = /(key|secret|token|password)/i.test(key);
    if (looksSensitive && value && !allowedLiteralValues.has(value) && !/^your[_-]/i.test(value)) {
      failures.push(`.env.example line ${index + 1} appears to contain a real secret for ${key}; use an empty placeholder.`);
    }
  }

  const migrationTransactionBoundary =
    "20260825075255_fix_settings_timezone_conflict_errors.sql";
  for (const migration of fs
    .readdirSync(filePath("supabase/migrations"))
    .filter((file) => file.endsWith(".sql") && file > migrationTransactionBoundary)
    .sort()) {
    const sql = read(`supabase/migrations/${migration}`);
    if (migrationRequiresExplicitTransaction(sql)) {
      assert(
        hasExplicitTransaction(sql),
        `${migration} contains a backfill or SET NOT NULL and must start with BEGIN; and end with COMMIT;.`,
      );
    }
  }

  const unsafeMigrationFixture = read(
    "tests/fixtures/governance/migration-backfill-without-transaction.sql.txt",
  );
  assert(
    migrationRequiresExplicitTransaction(unsafeMigrationFixture) &&
      !hasExplicitTransaction(unsafeMigrationFixture),
    "The migration transaction negative fixture must remain an unsafe backfill without BEGIN/COMMIT.",
  );

  const requiredAppRoutes = [
    "app/(app)/timeline/page.tsx",
    "app/(app)/behaviors/page.tsx",
    "app/(app)/analytics/page.tsx",
    "app/(app)/export/page.tsx",
    "app/(app)/settings/page.tsx",
  ];

  for (const route of requiredAppRoutes) {
    assert(exists(route), `Required app route is missing: ${route}`);
  }

  const forbiddenDashboardPaths = [
    "app/dashboard/page.tsx",
    "app/(app)/dashboard/page.tsx",
  ];
  for (const route of forbiddenDashboardPaths) {
    assert(!exists(route), `Forbidden dashboard route exists: ${route}`);
  }
  assert(!read("lib/navigation.ts").includes("/dashboard"), "Navigation must not include /dashboard.");

  const interactionCheck = spawnSync(
    process.execPath,
    [filePath("scripts/check-interactions.mjs")],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  assert(
    interactionCheck.status === 0,
    `Interaction registry validation failed:\n${(
      interactionCheck.stderr || interactionCheck.stdout || "Unknown error"
    ).trim()}`,
  );

  const coreCheck = spawnSync(process.execPath, [filePath("scripts/check-core-portability.mjs")], {
    cwd: root, encoding: "utf8",
  });
  assert(coreCheck.status === 0, `Core portability validation failed:\n${(
    coreCheck.stderr || coreCheck.stdout || "Unknown error"
  ).trim()}`);

  const desktopDependencies = spawnSync(process.execPath, [filePath("scripts/check-desktop-dependencies.mjs")], {
    cwd: root, encoding: "utf8",
  });
  assert(desktopDependencies.status === 0, `Desktop dependency validation failed:\n${(
    desktopDependencies.stderr || desktopDependencies.stdout || "Unknown error"
  ).trim()}`);

  const loadInteractionCheck = spawnSync(
    process.execPath,
    [filePath("scripts/check-load-test-interactions.mjs")],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  assert(
    loadInteractionCheck.status === 0,
    `Load interaction manifest validation failed:\n${(
      loadInteractionCheck.stderr ||
      loadInteractionCheck.stdout ||
      "Unknown error"
    ).trim()}`,
  );

  if (!exists("supabase/config.toml")) {
    notes.push("Supabase project has not been initialized yet; run `npm run supabase -- init` during the Supabase ticket before creating migrations.");
  }

  if (failures.length > 0) {
    console.error(`agents:check failed with ${failures.length} issue(s):`);
    for (const failure of failures) console.error(`- ${failure}`);
    if (notes.length > 0) {
      console.error("Notes:");
      for (const note of notes) console.error(`- ${note}`);
    }
    process.exit(1);
  }

  console.log("agents:check passed (repository contracts checked).");
  for (const note of notes) console.log(`note: ${note}`);
}

// Run the check only from the command line; tests import the helpers above.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAgentsCheck();
}
