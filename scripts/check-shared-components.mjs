// Shared-component boundary: no file that Cadence for Mac compiles may import Next.js,
// a Server Action, server-only code or anything under app/.
//
// Nothing else catches this. `next` resolves from the root node_modules, so
// `npm run desktop:typecheck` and `vite build` both pass with a `next/navigation` import in a
// shared component; the import fails only when the Mac app runs.
//
// The check walks the static import graph from the desktop entry points with the TypeScript
// compiler API and the aliases in apps/desktop/tsconfig.json. Type-only imports are skipped
// because the build erases them.
//
// Run: node scripts/check-shared-components.mjs
// Test: tests/governance-shared-component-boundary.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const DESKTOP_DIR = "apps/desktop";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * Violations that exist today and are accepted for now. Key: "<importing file> -> <specifier>".
 * Add a line only with a reason; remove it when the import goes. A stale line fails the check.
 */
export const BASELINE = new Map([
  // The Mac's ?bench=settings and ?bench=chat development benches reuse the web design-system
  // fixtures. Both modules are portable today (no Next.js, no Server Action), and the check
  // still walks into them, so a forbidden import added there fails. Moving them out of app/
  // (for example to components/design-system/) would remove these two lines.
  ["apps/desktop/src/settings-bench.tsx -> @/app/design-system/ConnectorBench", "Mac Settings bench reuses the web connector fixtures"],
  ["apps/desktop/src/chat-bench.tsx -> @/app/design-system/chat-fixtures", "Mac Chat bench reuses the web chat fixtures"],
]);

/**
 * Aliases in apps/desktop/vite.config.ts that this check resolves the same way Vite does.
 * "@" is the repository root, matching `paths` in apps/desktop/tsconfig.json. A new alias can
 * point a specifier at a different file than TypeScript sees, so the check refuses to run
 * until the alias is listed here and, where needed, handled in `resolveImport`.
 */
// `jsbi` (Ticket 401) swaps the Temporal polyfill's BigInt emulation for
// packages/core/src/temporal-native-bigint.ts. Only that node_modules package imports `jsbi`, never
// a file this check walks, so resolveImport and apps/desktop/tsconfig.json need no entry for it.
export const KNOWN_VITE_ALIASES = new Set(["@", "jsbi"]);

export const FIX = [
  "Fix: a file the Mac compiles must not import Next.js, a Server Action, server-only code or app/.",
  "  - For a link or a refresh, use RuntimeLink and useRefresh from @cadence/ui/runtime.",
  "  - For a Server Action, take the action as a prop or callback. The web page passes the",
  "    action; the Mac passes its own from apps/desktop/src/local-actions.ts.",
  "  - For server-only code, move the pure part to packages/core or split the file so the",
  "    part the Mac needs does not import it.",
  "  - If only a type is needed, write `import type`. Type-only imports are erased and allowed.",
].join("\n");

function toPosix(file) {
  return file.split(path.sep).join("/");
}

function isSourceFile(file) {
  return SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) && !/\.d\.[mc]?ts$/.test(file);
}

function stringLiteralText(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

/** True when the build erases the whole import or export declaration. */
function isErased(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false; // side-effect import
    if (clause.isTypeOnly) return true;
    if (clause.name) return false;
    const bindings = clause.namedBindings;
    return Boolean(bindings && ts.isNamedImports(bindings) && bindings.elements.length &&
      bindings.elements.every((element) => element.isTypeOnly));
  }
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return Boolean(clause && ts.isNamedExports(clause) && clause.elements.length &&
    clause.elements.every((element) => element.isTypeOnly));
}

/**
 * Reads one module's source. Returns the specifiers that survive compilation, with their
 * 1-based line, and whether the module's first statement is "use server".
 */
export function readModule(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const first = source.statements[0];
  const useServer = Boolean(first && ts.isExpressionStatement(first) &&
    stringLiteralText(first.expression) === "use server");
  const imports = [];
  const add = (literal) => {
    const specifier = stringLiteralText(literal);
    if (specifier === null) return;
    imports.push({ specifier, line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1 });
  };
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!isErased(node)) add(node.moduleSpecifier);
      return;
    }
    if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    }
    if (ts.isCallExpression(node) && node.arguments.length &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
         (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      add(node.arguments[0]);
    }
    // `import("x")` in a type position is a type query, never a runtime import.
    if (ts.isTypeNode(node)) return;
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { imports, useServer };
}

function forbiddenSpecifier(specifier) {
  if (specifier === "next" || specifier.startsWith("next/")) return "imports Next.js";
  if (specifier === "server-only") return "imports server-only code";
  return null;
}

/**
 * Walks the import graph and returns every boundary violation.
 *
 * @param {object} input
 * @param {string} input.root absolute repository root
 * @param {string[]} input.entries absolute entry files, most important first
 * @param {ts.CompilerOptions} input.compilerOptions options of the desktop tsconfig
 * @param {{ fileExists(file: string): boolean, readFile(file: string): string | undefined,
 *   realpath?(file: string): string, directoryExists?(directory: string): boolean }} input.host
 * @param {Map<string, string>} [input.baseline]
 */
export function findBoundaryViolations({ root, entries, compilerOptions, host, baseline = new Map() }) {
  const relative = (file) => toPosix(path.relative(root, file));
  const cache = ts.createModuleResolutionCache(root, (name) => name, compilerOptions);
  const modules = new Map();
  const parents = new Map();
  const load = (file) => {
    if (!modules.has(file)) modules.set(file, readModule(file, host.readFile(file) ?? ""));
    return modules.get(file);
  };
  const resolveImport = (specifier, importer) => {
    const resolved = ts.resolveModuleName(specifier, importer, compilerOptions, host, cache).resolvedModule;
    if (!resolved) return null;
    const file = host.realpath ? host.realpath(resolved.resolvedFileName) : resolved.resolvedFileName;
    const inside = !relative(file).startsWith("../") && !path.isAbsolute(relative(file));
    if (!inside || relative(file).split("/").includes("node_modules") || !isSourceFile(file)) return null;
    return file;
  };

  const violations = [];
  const usedBaseline = new Set();
  const queue = [];
  for (const entry of entries) {
    if (parents.has(entry)) continue;
    parents.set(entry, null);
    queue.push(entry);
    while (queue.length) {
      const file = queue.shift();
      for (const { specifier, line } of load(file).imports) {
        const target = resolveImport(specifier, file);
        let reason = forbiddenSpecifier(specifier);
        if (!reason && target) {
          const targetPath = relative(target);
          if (targetPath.startsWith("app/")) reason = `imports ${targetPath}, which is under app/ (web-only)`;
          else if (load(target).useServer) reason = `imports ${targetPath}, a "use server" module (Server Action)`;
        }
        if (reason) {
          const key = `${relative(file)} -> ${specifier}`;
          if (!baseline.has(key)) {
            const chain = [];
            for (let step = file; step; step = parents.get(step)) chain.unshift(relative(step));
            violations.push({ file: relative(file), line, specifier, reason, chain });
            // Do not walk into the forbidden module: its own imports are the web's business.
            continue;
          }
          usedBaseline.add(key);
          // An accepted app/ module is compiled by the Mac, so its own imports are checked.
          // An accepted Server Action is not walked: the Mac cannot run it whatever it imports.
          if (!target || load(target).useServer) continue;
        }
        if (target && !parents.has(target)) {
          parents.set(target, file);
          queue.push(target);
        }
      }
    }
  }
  const staleBaseline = [...baseline.keys()].filter((key) => !usedBaseline.has(key));
  const files = [...parents.keys()].map(relative);
  return {
    violations,
    staleBaseline,
    files,
    sharedFiles: files.filter((file) => !file.startsWith(`${DESKTOP_DIR}/`)),
  };
}

export function formatViolation(violation) {
  return [
    `${violation.file}:${violation.line} ${violation.reason} ("${violation.specifier}").`,
    "  Cadence for Mac compiles this file through:",
    ...violation.chain.map((file, index) => `    ${"  ".repeat(index)}${index ? "└ " : ""}${file}`),
  ].join("\n");
}

export function formatReport(result) {
  const lines = [];
  if (result.violations.length) {
    lines.push(
      `Shared-component boundary: ${result.violations.length} forbidden import(s) in files Cadence for Mac compiles.`,
      "",
      ...result.violations.map(formatViolation),
      "",
      FIX,
    );
  }
  if (result.staleBaseline.length) {
    lines.push(
      "Baseline entries in scripts/check-shared-components.mjs no longer match an import. Delete them:",
      ...result.staleBaseline.map((key) => `  ${key}`),
    );
  }
  return lines.join("\n");
}

/** Module scripts in apps/desktop/index.html, then every other source file tsc compiles there. */
export function desktopEntries(root) {
  const desktop = path.join(root, DESKTOP_DIR);
  const html = fs.readFileSync(path.join(desktop, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map((match) => path.join(desktop, match[1].replace(/^\//, "")));
  const rest = ts.sys.readDirectory(path.join(desktop, "src"), SOURCE_EXTENSIONS)
    .map((file) => path.normalize(file))
    .filter((file) => isSourceFile(file) && !scripts.includes(file))
    .sort();
  return [...scripts, ...rest];
}

/** Alias names declared in apps/desktop/vite.config.ts that this check does not know. */
export function unknownViteAliases(configText) {
  const source = ts.createSourceFile("vite.config.ts", configText, ts.ScriptTarget.Latest, false);
  const unknown = [];
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "alias") {
      const value = node.initializer;
      if (ts.isObjectLiteralExpression(value)) {
        for (const property of value.properties) {
          const name = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
            ? property.name.text : property.getText(source);
          if (!KNOWN_VITE_ALIASES.has(name)) unknown.push(name);
        }
      } else unknown.push(value.getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return unknown;
}

export function checkRepository(root) {
  const desktop = path.join(root, DESKTOP_DIR);
  const configPath = path.join(desktop, "tsconfig.json");
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, desktop);
  const aliases = unknownViteAliases(fs.readFileSync(path.join(desktop, "vite.config.ts"), "utf8"));
  if (aliases.length) {
    throw new Error(
      `apps/desktop/vite.config.ts declares alias(es) this check does not know: ${aliases.join(", ")}.\n` +
      "An alias changes which file the Mac build loads. Add it to KNOWN_VITE_ALIASES in " +
      "scripts/check-shared-components.mjs and make resolveImport follow it (and add the same " +
      "`paths` entry to apps/desktop/tsconfig.json). If it stubs a forbidden module on purpose, " +
      "say so in a comment there.",
    );
  }
  return findBoundaryViolations({
    root,
    entries: desktopEntries(root),
    compilerOptions: config.options,
    host: ts.sys,
    baseline: BASELINE,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkRepository(root);
  const report = formatReport(result);
  if (report) {
    console.error(report);
    process.exit(1);
  }
  console.log(`shared-component boundary passed (${result.sharedFiles.length} shared files, ${result.files.length} compiled by the Mac).`);
}
